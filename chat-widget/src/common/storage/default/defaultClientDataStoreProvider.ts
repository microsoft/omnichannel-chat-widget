/* eslint-disable @typescript-eslint/no-explicit-any */

import { LogLevel, TelemetryEvent } from "../../telemetry/TelemetryConstants";

import type { IContextDataStore } from "../../interfaces/IContextDataStore";
import { StorageType } from "../../Constants";
import { TelemetryHelper } from "../../telemetry/TelemetryHelper";
import { chatKeys } from "./chatKeys";
import { inMemoryDataStore } from "./defaultInMemoryDataStore";

export const isCookieAllowed = () => {
    try {
        localStorage;
        sessionStorage;
        return true;
    } catch (error) {
        if (!(window as any).TPCWarningLogged) {
            console.warn("Third party cookies blocked.");
            TelemetryHelper.logActionEvent(LogLevel.WARN, {
                Event: TelemetryEvent.ThirdPartyCookiesBlocked,
                Description: "Third party cookies are blocked. Cannot access local storage or session storage."
            });
            (window as any).TPCWarningLogged = true;
        }
        return false;
    }
};

interface ChatSnapshot {
    data?: unknown;
    ids?: string[];
    revision?: number;
    discardedIds?: Record<string, number>;
    expiry: number;
}

// A host post is not a confirmed write. Keep only the ordering metadata for its broadcast retry.
const hostSnapshots = new Map<string, ChatSnapshot>();

const readSnapshot = (storage: Storage, key: string): ChatSnapshot | undefined => {
    const value = storage.getItem(key);
    return value ? JSON.parse(value) : undefined;
};

// Either writer can win the payload race. Its snapshot must also retain the other writer's discards.
const mergeDiscards = (now: number, ...snapshots: (ChatSnapshot | undefined)[]) => {
    const merged: Record<string, number> = {};
    for (const snapshot of snapshots) {
        for (const [id, expiry] of Object.entries(snapshot?.discardedIds ?? {})) {
            if (expiry >= now) {
                merged[id] = Math.max(merged[id] ?? 0, expiry);
            }
        }
    }
    return merged;
};

// The base key stays readable by older bundles. While discards are live, keep one
// complete checkpoint so a concurrent writer cannot publish a stale reset over a replacement.
const latestSnapshot = (base: ChatSnapshot | undefined, checkpoint: ChatSnapshot | undefined, now: number) => {
    if (!base || !checkpoint) {
        return base;
    }
    if (base.revision === undefined) {
        // A legacy bundle wrote the original { data, expiry } envelope.
        const ids = typeof base.data === "string" ? chatKeys(JSON.parse(base.data)) : [];
        return ids.some(id => (checkpoint.discardedIds?.[id] ?? 0) >= now)
            ? checkpoint : { ...checkpoint, ...base, ids };
    }
    if (base.revision !== checkpoint.revision) {
        return base.revision > (checkpoint.revision ?? 0) ? base : checkpoint;
    }
    // Concurrent updates can start from the same revision. A discard wins over
    // the discarded chat, but not over a different chat.
    const discarded = base.ids?.some(id => (checkpoint.discardedIds?.[id] ?? 0) >= now);
    const replacement = !base.ids?.length && checkpoint.ids?.some(id => !base.discardedIds?.[id]);
    return discarded || replacement ? checkpoint : base;
};

const reconcile = (base: ChatSnapshot, checkpoint: ChatSnapshot, now: number): ChatSnapshot => ({
    ...(latestSnapshot(base, checkpoint, now) ?? base),
    discardedIds: mergeDiscards(now, base, checkpoint)
});

interface DefaultClientDataStore extends IContextDataStore {
    setData: (key: string, data: unknown, chat?: { ids: string[]; discardedIds?: string[]; direct: boolean }) => boolean;
}

export const defaultClientDataStoreProvider = (cacheTtlinMins = 0, storageType: StorageType = StorageType.localStorage): DefaultClientDataStore => {
    const ttlInMs = cacheTtlinMins * 60 * 1000;

    const dataStoreProvider: DefaultClientDataStore = {
        setData: (key, data, chat) => {
            try {
                const storage = isCookieAllowed() ? (storageType === StorageType.localStorage ? localStorage : sessionStorage) : undefined;
                const hostKey = `${storageType}:${key}`;
                const now = Date.now();
                const shared = storageType === StorageType.localStorage && !!chat;
                const checkpointKey = `${key}:checkpoint`;
                const original = storage && chat ? storage.getItem(key) : null;
                const base: ChatSnapshot | undefined = original ? JSON.parse(original) : undefined;
                const checkpoint = shared && storage ? readSnapshot(storage, checkpointKey) : undefined;
                const cached = storage ? latestSnapshot(base, checkpoint, now) : hostSnapshots.get(hostKey);
                const current = cached && cached.expiry >= now ? cached : undefined;
                // Do not let an old tab restore a discarded chat or a delayed reset clear a newer chat.
                const currentIds = current?.ids ?? (chat?.discardedIds?.length && typeof current?.data === "string"
                    ? chatKeys(JSON.parse(current.data)) : []);
                const delayedReset = current && chat?.discardedIds?.length && !chat.ids.length && currentIds.length &&
                    !currentIds.some(id => chat.discardedIds?.includes(id));
                const discardedIds = storage ? mergeDiscards(now, base, checkpoint) : mergeDiscards(now, cached);
                if (chat?.ids.some(id => discardedIds[id])) {
                    return false;
                }
                const newDiscards = chat?.discardedIds?.filter(id => !discardedIds[id]) ?? [];
                if (delayedReset && !newDiscards.length) {
                    return false;
                }
                for (const id of newDiscards) {
                    discardedIds[id] = now + ttlInMs;
                }
                const snapshot = {
                    expiry: delayedReset ? current.expiry : now + ttlInMs,
                    ids: delayedReset ? currentIds : chat?.ids,
                    discardedIds: Object.keys(discardedIds).length ? discardedIds : undefined
                };
                if (!storage) {
                    if (!delayedReset) {
                        const type = storageType === StorageType.localStorage ? "localStorage" : "sessionStorage";
                        parent.postMessage({ key, data, type }, "*");
                    }
                    if (chat) {
                        hostSnapshots.set(hostKey, snapshot);
                    }
                } else if (key) {
                    let value: ChatSnapshot = {
                        data: delayedReset ? current.data : data,
                        ...snapshot,
                        // A delayed cleanup adds markers, not a new version of the current chat.
                        revision: shared ? (cached?.revision ?? 0) + (delayedReset ? 0 : 1) : undefined
                    };
                    let strItem = JSON.stringify(value);
                    if (shared && snapshot.discardedIds) {
                        storage.setItem(checkpointKey, strItem);
                        const latest = storage.getItem(key);
                        if (latest && latest !== original) {
                            value = reconcile(JSON.parse(latest), value, now);
                            strItem = JSON.stringify(value);
                            storage.setItem(checkpointKey, strItem);
                        }
                    }
                    storage.setItem(key, strItem);
                    if (shared) {
                        const raw = storage.getItem(checkpointKey);
                        if (raw && raw !== strItem) {
                            const other: ChatSnapshot = JSON.parse(raw);
                            if (!snapshot.discardedIds && !Object.keys(mergeDiscards(now, other)).length) {
                                storage.removeItem(checkpointKey);
                            } else {
                                const merged = JSON.stringify(reconcile(value, other, now));
                                if (merged !== strItem) {
                                    storage.setItem(key, merged);
                                    strItem = merged;
                                }
                                if (merged !== raw) {
                                    storage.setItem(checkpointKey, merged);
                                }
                            }
                        }
                    }
                    return !chat?.direct || storage.getItem(key) === strItem;
                }
            } catch (error) {
                TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                    Event: TelemetryEvent.ClientDataStoreProviderFailed,
                    ExceptionDetails: error,
                    Description: "Unable to store data in the client cache."
                });
            }
            return false;
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        getData: (key: any) => {
            if (isCookieAllowed()) {
                const storage = storageType === StorageType.localStorage ? localStorage : sessionStorage;
                const now = Date.now();
                const base = readSnapshot(storage, key);
                const checkpoint = storageType === StorageType.localStorage ? readSnapshot(storage, `${key}:checkpoint`) : undefined;
                const itemInJson = latestSnapshot(base, checkpoint, now);
                if (itemInJson) {
                    if (now > itemInJson.expiry) {
                        if (!Object.keys(mergeDiscards(now, base, checkpoint)).length) {
                            storage.removeItem(key);
                            storage.removeItem(`${key}:checkpoint`);
                        }
                        return null;
                    }
                    return itemInJson.data;
                }
            } else {
                // get data from in memory db when cookie is disabled
                return inMemoryDataStore().getData(key);
            }
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        removeData: (key: any) => {
            hostSnapshots.delete(`${storageType}:${key}`);
            if (isCookieAllowed()) {
                if (key) {
                    const storage = storageType === StorageType.localStorage ? localStorage : sessionStorage;
                    storage.removeItem(key);
                    storage.removeItem(`${key}:checkpoint`);
                }
            } else {
                // get data from in memory db when cookie is disabled
                return inMemoryDataStore().removeData(key);
            }
        }
    };
    return dataStoreProvider;
};