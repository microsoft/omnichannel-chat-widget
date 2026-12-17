/* eslint-disable @typescript-eslint/no-explicit-any */

import { LogLevel, TelemetryEvent } from "../../telemetry/TelemetryConstants";

import type { IContextDataStore } from "../../interfaces/IContextDataStore";
import { StorageType } from "../../Constants";
import { TelemetryHelper } from "../../telemetry/TelemetryHelper";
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
    chatId?: string;
    discardedIds?: Record<string, number>;
    expiry: number;
}

// A host post is not a confirmed write. Keep only the ordering metadata for its broadcast retry.
const hostSnapshots = new Map<string, ChatSnapshot>();

// A discard moves the cache to a new slot. A tab already writing to the old slot
// cannot overwrite the reset or its replacement, even before broadcast delivery.
const activeSlot = (storage: Storage, key: string) => {
    const generation = storage.getItem(`${key}:generation`);
    return generation ? `${key}:${generation}` : key;
};

const writeSnapshot = (storage: Storage, key: string, slot: string, value: string, rotate: boolean, direct = false) => {
    const generation = rotate ? newGuid() : undefined;
    const target = generation ? `${key}:${generation}` : slot;
    storage.setItem(target, value);
    if (activeSlot(storage, key) !== slot) {
        storage.removeItem(target);
        return false;
    }
    if (generation) {
        try {
            storage.setItem(`${key}:generation`, generation);
        } catch (error) {
            storage.removeItem(target);
            throw error;
        }
        storage.removeItem(slot);
    }
    return !direct || storage.getItem(target) === value;
};

interface DefaultClientDataStore extends IContextDataStore {
    setData: (key: string, data: unknown, chat?: { id?: string; discardedIds?: string[]; direct: boolean }) => boolean;
}

export const defaultClientDataStoreProvider = (cacheTtlinMins = 0, storageType: StorageType = StorageType.localStorage): DefaultClientDataStore => {
    const ttlInMs = cacheTtlinMins * 60 * 1000;

    const dataStoreProvider: DefaultClientDataStore = {
        setData: (key, data, chat) => {
            try {
                const storage = isCookieAllowed() ? (storageType === StorageType.localStorage ? localStorage : sessionStorage) : undefined;
                const hostKey = `${storageType}:${key}`;
                const now = Date.now();
                const slot = storage ? activeSlot(storage, key) : key;
                const previous = chat && storage?.getItem(slot);
                const cached: ChatSnapshot | undefined = storage ? previous && JSON.parse(previous) : hostSnapshots.get(hostKey);
                const current = cached && cached.expiry >= now ? cached : undefined;
                // Do not let an old tab restore a discarded chat or a delayed reset clear a newer chat.
                const delayedReset = chat?.discardedIds?.length && !chat.id && current?.chatId && !chat.discardedIds.includes(current.chatId);
                const discardedIds = { ...cached?.discardedIds };
                for (const id of Object.keys(discardedIds)) {
                    if (discardedIds[id] < now) {
                        delete discardedIds[id];
                    }
                }
                if (chat?.id && discardedIds[chat.id]) {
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
                    chatId: delayedReset ? current.chatId : chat?.id,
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
                    const strItem = JSON.stringify({ data: delayedReset ? current.data : data, ...snapshot });
                    return writeSnapshot(storage, key, slot, strItem, newDiscards.length > 0 && storageType === StorageType.localStorage, chat?.direct);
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
                const slot = activeSlot(storage, key);
                const item = storage.getItem(slot);
                if (item !== null) {
                    const itemInJson: ChatSnapshot = JSON.parse(item);
                    const now = Date.now();
                    if (now > itemInJson.expiry) {
                        if (!Object.values(itemInJson.discardedIds ?? {}).some(expiry => expiry >= now)) {
                            storage.removeItem(slot);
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
                    storage.removeItem(activeSlot(storage, key));
                    storage.removeItem(`${key}:generation`);
                }
            } else {
                // get data from in memory db when cookie is disabled
                return inMemoryDataStore().removeData(key);
            }
        }
    };
    return dataStoreProvider;
};