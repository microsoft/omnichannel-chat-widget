/* eslint-disable @typescript-eslint/no-explicit-any */

import { LogLevel, TelemetryEvent } from "../../telemetry/TelemetryConstants";

import type { IContextDataStore } from "../../interfaces/IContextDataStore";
import { StorageType } from "../../Constants";
import { TelemetryHelper } from "../../telemetry/TelemetryHelper";
import { chatKeys } from "./chatKeys";
import { inMemoryDataStore } from "./defaultInMemoryDataStore";
import { newGuid } from "../../utils";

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

const checkpointKeys = (storage: Storage, key: string) => {
    const prefix = `${key}:checkpoint:`;
    return Object.keys(storage).filter(name => name.startsWith(prefix));
};

// A shared checkpoint can itself be overwritten between a read and a repair write.
// Each write publishes an immutable snapshot. Only its observed predecessors can be retired.
const readSharedChat = (storage: Storage, key: string, now: number) => {
    const keys = checkpointKeys(storage, key);
    const snapshots = keys.map(name => readSnapshot(storage, name));
    const base = readSnapshot(storage, key);
    if (!keys.length) {
        return { keys, cached: base };
    }
    const discardedIds = mergeDiscards(now, base, ...snapshots);
    let latest: ChatSnapshot | undefined;
    for (const snapshot of [base, ...snapshots]) {
        if (snapshot?.revision === undefined || snapshot.ids?.some(id => discardedIds[id])) {
            continue;
        }
        if (!latest || snapshot.revision > (latest.revision ?? 0) ||
            (snapshot.revision === latest.revision && !latest.ids?.length && snapshot.ids?.length)) {
            latest = snapshot;
        }
    }
    if (base && base.revision === undefined && typeof base.data === "string") {
        // Legacy bundles still write the original { data, expiry } envelope.
        const ids = chatKeys(JSON.parse(base.data));
        if (!ids.some(id => discardedIds[id])) {
            latest = { ...base, ids, revision: latest?.revision };
        }
    }
    return { keys, cached: { ...(latest ?? { expiry: 0 }), discardedIds } };
};

interface DefaultClientDataStore extends IContextDataStore {
    setData: (key: string, data: unknown, chat?: { ids: string[]; discardedIds?: string[] }) => boolean;
}

export const defaultClientDataStoreProvider = (cacheTtlinMins = 0, storageType: StorageType = StorageType.localStorage): DefaultClientDataStore => {
    const ttlInMs = cacheTtlinMins * 60 * 1000;

    const dataStoreProvider: DefaultClientDataStore = {
        setData: (key, data, chat) => {
            let committed = false;
            try {
                const storage = isCookieAllowed() ? (storageType === StorageType.localStorage ? localStorage : sessionStorage) : undefined;
                const hostKey = `${storageType}:${key}`;
                const now = Date.now();
                const shared = storageType === StorageType.localStorage && !!chat;
                const { keys, cached } = storage && shared ? readSharedChat(storage, key, now) : {
                    keys: [],
                    cached: storage ? (chat ? readSnapshot(storage, key) : undefined) : hostSnapshots.get(hostKey)
                };
                const current = cached && cached.expiry >= now ? cached : undefined;
                // Do not let an old tab restore a discarded chat or a delayed reset clear a newer chat.
                const currentIds = current?.ids ?? (chat?.discardedIds?.length && typeof current?.data === "string"
                    ? chatKeys(JSON.parse(current.data)) : []);
                const delayedReset = current && chat?.discardedIds?.length && !chat.ids.length && currentIds.length &&
                    !currentIds.some(id => chat.discardedIds?.includes(id));
                const discardedIds = mergeDiscards(now, cached);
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
                    const value: ChatSnapshot = {
                        data: delayedReset ? current.data : data,
                        ...snapshot,
                        // A delayed cleanup adds markers, not a new version of the current chat.
                        revision: shared ? (cached?.revision ?? 0) + (delayedReset ? 0 : 1) : undefined
                    };
                    const strItem = JSON.stringify(value);
                    storage.setItem(key, strItem);
                    // Retrying a committed event after a checkpoint failure can undo a later update.
                    committed = true;
                    if (shared) {
                        storage.setItem(`${key}:checkpoint:${newGuid()}`, strItem);
                        keys.forEach(name => storage.removeItem(name));
                    }
                }
            } catch (error) {
                TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                    Event: TelemetryEvent.ClientDataStoreProviderFailed,
                    ExceptionDetails: error,
                    Description: committed ? "Unable to update the chat cache checkpoints." : "Unable to store data in the client cache."
                });
            }
            return committed;
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        getData: (key: any) => {
            if (isCookieAllowed()) {
                const storage = storageType === StorageType.localStorage ? localStorage : sessionStorage;
                const now = Date.now();
                const { keys, cached: itemInJson } = storageType === StorageType.localStorage
                    ? readSharedChat(storage, key, now) : { keys: [], cached: readSnapshot(storage, key) };
                if (itemInJson) {
                    if (now > itemInJson.expiry) {
                        if (!Object.keys(mergeDiscards(now, itemInJson)).length) {
                            storage.removeItem(key);
                            keys.forEach(name => storage.removeItem(name));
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
                    const keys = storageType === StorageType.localStorage ? checkpointKeys(storage, key) : [];
                    storage.removeItem(key);
                    keys.forEach(name => storage.removeItem(name));
                }
            } else {
                // get data from in memory db when cookie is disabled
                return inMemoryDataStore().removeData(key);
            }
        }
    };
    return dataStoreProvider;
};