/* eslint-disable @typescript-eslint/no-explicit-any */

import { LogLevel, TelemetryEvent } from "../../telemetry/TelemetryConstants";

import type { IContextDataStore } from "../../interfaces/IContextDataStore";
import { StorageType } from "../../Constants";
import { TelemetryHelper } from "../../telemetry/TelemetryHelper";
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
    chatId?: string;
    discardedIds?: Record<string, number>;
    expiry: number;
}

// A host post is not a confirmed write. Keep only the ordering metadata for its broadcast retry.
const hostSnapshots = new Map<string, ChatSnapshot>();

interface DefaultClientDataStore extends IContextDataStore {
    setData: (key: string, data: unknown, chat?: { id?: string; discardedId?: string; direct: boolean }) => boolean;
}

export const defaultClientDataStoreProvider = (cacheTtlinMins = 0, storageType: StorageType = StorageType.localStorage): DefaultClientDataStore => {
    let ttlInMs = 0;

    if (ttlInMs == 0) {
        ttlInMs = cacheTtlinMins * 60 * 1000;
    }

    const dataStoreProvider: DefaultClientDataStore = {
        setData: (key, data, chat) => {
            try {
                const storage = isCookieAllowed() ? (storageType === StorageType.localStorage ? localStorage : sessionStorage) : undefined;
                const hostKey = `${storageType}:${key}`;
                const now = Date.now();
                const previous = chat && storage?.getItem(key);
                const cached: ChatSnapshot | undefined = previous ? JSON.parse(previous) : hostSnapshots.get(hostKey);
                const current = cached && cached.expiry >= now ? cached : undefined;
                // Do not let an old tab restore a discarded chat or a delayed reset clear a newer chat.
                const delayedReset = chat?.discardedId && !chat.direct && !chat.id && current?.chatId && current.chatId !== chat.discardedId;
                const discardedIds = { ...current?.discardedIds };
                for (const id of Object.keys(discardedIds)) {
                    if (discardedIds[id] < now) {
                        delete discardedIds[id];
                    }
                }
                if ((chat?.id && discardedIds[chat.id]) || delayedReset) {
                    return false;
                }
                if (chat?.discardedId) {
                    discardedIds[chat.discardedId] ??= now + ttlInMs;
                }
                const snapshot = {
                    expiry: now + ttlInMs,
                    chatId: chat?.id,
                    discardedIds: Object.keys(discardedIds).length ? discardedIds : undefined
                };
                if (!storage) {
                    const type = storageType === StorageType.localStorage ? "localStorage" : "sessionStorage";
                    parent.postMessage({ key, data, type }, "*");
                    if (chat) {
                        hostSnapshots.set(hostKey, snapshot);
                    }
                } else if (key) {
                    const strItem = JSON.stringify({ data, ...snapshot });
                    storage.setItem(key, strItem);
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
                let item;
                if (storageType === StorageType.localStorage) {
                    item = localStorage.getItem(key);
                } else {
                    item = sessionStorage.getItem(key);
                }
                //Return item if not expired
                let itemInJson = undefined;
                if (item !== null) {
                    itemInJson = JSON.parse(item);
                    const now = new Date();
                    // compare the expiry time of the item with the current time
                    if (now.getTime() > itemInJson.expiry) {
                        // If the item is expired, delete the item from storage
                        // and return null
                        localStorage.removeItem(key);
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
                        return localStorage.removeItem(key);
                    } else {
                        return sessionStorage.removeItem(key);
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