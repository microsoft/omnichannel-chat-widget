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
    generation?: string;
    revision?: number;
    discardedIds?: Record<string, number>;
    expiry: number;
}

export interface CheckpointRetry {
    id?: string;
    legacyExpiry?: number;
    snapshot: ChatSnapshot;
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

const generationKey = (key: string, generation = "") => `${key}:generation:${generation}`;

// A writer can resume after removal at either setItem. Only a new cache creates
// a generation key. Publishing a late base or checkpoint cannot recreate it.
const removeSharedChat = (storage: Storage, key: string, keys: string[]) => {
    const prefix = generationKey(key);
    const generations = Object.keys(storage).filter(name => name.startsWith(prefix));
    storage.removeItem(key);
    keys.forEach(name => storage.removeItem(name));
    // A replacement saved during removal still owns its generation.
    const remaining = new Set(checkpointKeys(storage, key).map(name => readSnapshot(storage, name)?.generation));
    for (const name of generations) {
        if (!remaining.has(name.slice(prefix.length))) {
            storage.removeItem(name);
        }
    }
};

// Checkpoints are immutable. A different set after the base read means a writer
// published or retired a checkpoint during this read. Never use a torn snapshot.
const readCheckpoints = (storage: Storage, key: string) => {
    const live = (snapshot?: ChatSnapshot) => !snapshot?.generation || storage.getItem(generationKey(key, snapshot.generation)) !== null;
    let keys = checkpointKeys(storage, key);
    for (let attempt = 0; attempt < 3; attempt++) {
        const snapshots = keys.map(name => readSnapshot(storage, name));
        const base = readSnapshot(storage, key);
        const active = snapshots.filter(live);
        const activeBase = live(base) ? base : undefined;
        const current = checkpointKeys(storage, key);
        if (current.length === keys.length && current.every(name => keys.includes(name)) && snapshots.every(Boolean)) {
            return { keys, snapshots: active, base: activeBase };
        }
        keys = current;
    }
    throw new Error("Chat cache checkpoints changed during each read attempt.");
};

const readSharedChat = (storage: Storage, key: string, now: number) => {
    const { keys, snapshots, base } = readCheckpoints(storage, key);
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
            latest = { ...base, ids, revision: latest?.revision, generation: latest?.generation };
        }
    }
    return { keys, cached: { ...(latest ?? { expiry: 0 }), discardedIds } };
};

interface DefaultClientDataStore extends IContextDataStore {
    setData: (key: string, data: unknown, chat?: { ids: string[]; discardedIds?: string[]; retry?: CheckpointRetry }) => boolean | CheckpointRetry;
}

export const defaultClientDataStoreProvider = (cacheTtlinMins = 0, storageType: StorageType = StorageType.localStorage): DefaultClientDataStore => {
    const ttlInMs = cacheTtlinMins * 60 * 1000;

    const dataStoreProvider: DefaultClientDataStore = {
        setData: (key, data, chat) => {
            let committed = false;
            let pending: CheckpointRetry | undefined;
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
                if (chat?.retry?.id) {
                    // Repair only the missing immutable checkpoint. Replaying setData as a new
                    // revision would overwrite later updates and extend the original expiry.
                    const { id, snapshot } = chat.retry;
                    const name = `${key}:checkpoint:${id}`;
                    if (storage && shared && cached && snapshot.generation === cached.generation && !keys.includes(name)) {
                        if (snapshot.expiry >= now && !snapshot.ids?.some(chatId => (cached.discardedIds?.[chatId] ?? 0) >= now)) {
                            storage.setItem(name, JSON.stringify({ data, ...snapshot }));
                        } else if (Object.keys(mergeDiscards(now, snapshot)).length) {
                            // The cleanup can outlive the chat it preserved.
                            storage.setItem(name, JSON.stringify({ generation: snapshot.generation, expiry: 0, discardedIds: snapshot.discardedIds }));
                        }
                    }
                    return true;
                }
                const revision = cached?.revision ?? 0;
                if (chat?.retry) {
                    // A failed base write can retry only into its original slot, never as a newer update.
                    const { snapshot } = chat.retry;
                    if (!storage || !shared || snapshot.generation !== cached?.generation ||
                        (!snapshot.generation && chat.retry.legacyExpiry !== cached?.expiry) ||
                        snapshot.revision !== revision + 1 || snapshot.expiry < now) {
                        return true;
                    }
                }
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
                    expiry: delayedReset ? current.expiry : chat?.retry?.snapshot.expiry ?? now + ttlInMs,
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
                    let generation = cached?.generation;
                    if (shared) {
                        pending = {
                            legacyExpiry: generation ? undefined : cached?.expiry,
                            snapshot: { generation, revision: revision + 1, expiry: snapshot.expiry }
                        };
                    }
                    if (shared && !generation) {
                        generation = newGuid();
                        const marker = generationKey(key, generation);
                        storage.setItem(marker, "1");
                        // Removal cannot retire a generation that did not exist yet. Recheck
                        // the legacy entry after registration, before publishing either copy.
                        let latest: ChatSnapshot | undefined;
                        try {
                            latest = readSharedChat(storage, key, now).cached;
                        } catch (error) {
                            storage.removeItem(marker);
                            throw error;
                        }
                        if (latest?.generation || latest?.data !== cached?.data || latest?.expiry !== cached?.expiry) {
                            storage.removeItem(marker);
                            // Retry a matching close only against the observed upgrade. The
                            // retry guard rejects a missing generation before registration.
                            if (latest?.generation && latest.ids?.some(id => currentIds.includes(id) && newDiscards.includes(id))) {
                                const retry = { generation: latest.generation, revision: (latest.revision ?? 0) + 1, expiry: snapshot.expiry };
                                return dataStoreProvider.setData(key, data, { ...chat, retry: { snapshot: retry } });
                            }
                            return true;
                        }
                    }
                    const metadata = {
                        ...snapshot,
                        generation,
                        // A delayed cleanup adds markers, not a new version of the current chat.
                        revision: shared ? revision + (delayedReset ? 0 : 1) : undefined
                    };
                    const item = { data: delayedReset ? current.data : data, ...metadata };
                    const strItem = JSON.stringify(item);
                    try {
                        storage.setItem(key, strItem);
                    } catch (error) {
                        if (shared && generation && !cached?.generation) {
                            storage.removeItem(generationKey(key, generation));
                        }
                        throw error;
                    }
                    committed = true;
                    if (shared) {
                        // Cleanup can retire A while B is about to publish. Retry B only
                        // into an empty cache, never after its own base was removed.
                        if (cached?.generation && cached.ids?.length && chat.ids.length &&
                            !chat.ids.some(id => cached.ids?.includes(id)) &&
                            storage.getItem(generationKey(key, cached.generation)) === null && storage.getItem(key) === strItem) {
                            const retry = { revision: 1, expiry: snapshot.expiry };
                            return dataStoreProvider.setData(key, data, { ...chat, retry: { snapshot: retry } });
                        }
                        const id = newGuid();
                        // Only a delayed cleanup saves a different payload from the broadcast.
                        pending = { id, snapshot: delayedReset ? item : metadata };
                        storage.setItem(`${key}:checkpoint:${id}`, strItem);
                        pending = undefined;
                        keys.forEach(name => storage.removeItem(name));
                    }
                }
            } catch (error) {
                TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                    Event: TelemetryEvent.ClientDataStoreProviderFailed,
                    ExceptionDetails: error,
                    Description: committed || chat?.retry ? "Unable to update the chat cache checkpoints." : "Unable to store data in the client cache."
                });
            }
            return pending ?? committed;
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
                            if (storageType === StorageType.localStorage) {
                                removeSharedChat(storage, key, keys);
                                // Another tab can publish a replacement during removal.
                                const afterRemoval = Date.now();
                                const replacement = readSharedChat(storage, key, afterRemoval).cached;
                                return replacement && replacement.expiry >= afterRemoval ? replacement.data : null;
                            }
                            storage.removeItem(key);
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
                    if (storageType === StorageType.localStorage) {
                        removeSharedChat(localStorage, key, checkpointKeys(localStorage, key));
                    } else {
                        sessionStorage.removeItem(key);
                    }
                }
            } else {
                // get data from in memory db when cookie is disabled
                return inMemoryDataStore().removeData(key);
            }
        }
    };
    return dataStoreProvider;
};