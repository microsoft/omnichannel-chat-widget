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
                const base = storage && chat ? readSnapshot(storage, key) : undefined;
                const checkpoint = shared && storage ? readSnapshot(storage, checkpointKey) : undefined;
                const cached = storage ? latestSnapshot(base, checkpoint, now) : hostSnapshots.get(hostKey);
                const current = cached && cached.expiry >= now ? cached : undefined;
                // Do not let an old tab restore a discarded chat or a delayed reset clear a newer chat.
                const currentIds = current?.ids ?? (chat?.discardedIds?.length && typeof current?.data === "string"
                    ? chatKeys(JSON.parse(current.data)) : []);
                const delayedReset = current && chat?.discardedIds?.length && !chat.ids.length && currentIds.length &&
                    !currentIds.some(id => chat.discardedIds?.includes(id));
                const discardedIds = { ...cached?.discardedIds };
                for (const id of Object.keys(discardedIds)) {
                    if (discardedIds[id] < now) {
                        delete discardedIds[id];
                    }
                }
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
                    const value = {
                        data: delayedReset ? current.data : data,
                        ...snapshot,
                        revision: shared ? (cached?.revision ?? 0) + 1 : undefined
                    };
                    const strItem = JSON.stringify(value);
                    if (shared && snapshot.discardedIds) {
                        storage.setItem(checkpointKey, strItem);
                        const latest = readSnapshot(storage, key);
                        if (latest?.revision && latestSnapshot(latest, value, now) === latest) {
                            storage.setItem(checkpointKey, JSON.stringify(latest));
                            return false;
                        }
                    }
                    storage.setItem(key, strItem);
                    if (shared) {
                        const latest = latestSnapshot(value, readSnapshot(storage, checkpointKey), now);
                        if (latest && latest !== value) {
                            storage.setItem(key, JSON.stringify(latest));
                            return false;
                        }
                        if (checkpoint && !snapshot.discardedIds) {
                            storage.removeItem(checkpointKey);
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
                const itemInJson = latestSnapshot(readSnapshot(storage, key),
                    storageType === StorageType.localStorage ? readSnapshot(storage, `${key}:checkpoint`) : undefined, now);
                if (itemInJson) {
                    if (now > itemInJson.expiry) {
                        if (!Object.values(itemInJson.discardedIds ?? {}).some(expiry => expiry >= now)) {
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