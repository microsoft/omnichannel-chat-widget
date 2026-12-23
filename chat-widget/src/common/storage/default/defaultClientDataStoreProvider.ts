/* eslint-disable @typescript-eslint/no-explicit-any */

import { ChatCacheBusyError, newGuid, parseCachedJson } from "../../utils";
import { LogLevel, TelemetryEvent } from "../../telemetry/TelemetryConstants";
import { chatKeys, enrichedReconnect, reconcileReconnectEdit } from "./chatKeys";

import type { IContextDataStore } from "../../interfaces/IContextDataStore";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { Md5 } from "md5-typescript";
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
    data?: unknown;
    ids?: string[];
    generation?: string;
    generationOrder?: number;
    replacedChatId?: string;
    revision?: number;
    replacesChat?: boolean;
    requiresBase?: boolean;
    discardedIds?: Record<string, number>;
    expiry: number;
}

export interface RestoreBase {
    generation?: string;
    legacyHash?: string;
    expiry: number;
    hadChat: boolean;
    lost?: boolean;
}

export interface CheckpointRetry {
    id?: string;
    legacyExpiry?: number;
    legacyHash?: string;
    hostWriterId?: string;
    sessionWriterId?: string;
    snapshot: ChatSnapshot;
}

// Only the originating tab retries a failed session write. Other tabs get a normal update.
const sessionRetries = new Map<string, { revision: number; baseHash?: string }>();
let sessionWriterId: string | undefined;
let sessionRevision = 0;

// A host post is not a confirmed write. Keep only the ordering metadata for its broadcast retry.
const hostSnapshots = new Map<string, ChatSnapshot>();
let hostWriterId: string | undefined;
let hostRevision = 0;

const readSnapshot = (storage: Storage, key: string): ChatSnapshot | undefined => {
    const value = storage.getItem(key);
    // A corrupt checkpoint is present but unusable. Only a missing key indicates a torn read.
    return value === null ? undefined : parseCachedJson<ChatSnapshot>(value) ?? { expiry: 0 };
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

const generationKey = (key: string, generation = "") => `${key}:generation:${generation}`;
const writerPrefix = (key: string) => `${key}:writer:`;

// A reconnect alias cannot override a known request or chat ID. A token-only
// discard still applies when a late snapshot adds the request for that token.
const discarded = (ids: string[] | undefined, data: unknown, markers: Record<string, number>) => {
    if (!ids?.length) {
        return false;
    }
    if (markers[ids[0]]) {
        return true;
    }
    if (!markers[ids[1]] || typeof data !== "string") {
        return false;
    }
    const domain = parseCachedJson<ILiveChatWidgetContext>(data)?.domainStates;
    const chatId = domain?.liveChatContext?.chatToken?.chatId ?? domain?.chatToken?.chatId;
    return typeof chatId === "string" && ids[1] === Md5.init(chatId);
};

const sharedKeys = (storage: Storage, key: string) => {
    const names = Object.keys(storage);
    const prefix = generationKey(key);
    const writers = writerPrefix(key);
    return {
        keys: names.filter(name => name.startsWith(`${key}:checkpoint:`)),
        generations: names.filter(name => name.startsWith(prefix) || name.startsWith(writers))
    };
};

// Retire only the generations observed with the entry. A late checkpoint cannot
// keep one alive, and a replacement can publish its base before its checkpoint.
const removeSharedChat = (storage: Storage, key: string, { keys, generations }: ReturnType<typeof sharedKeys>, expiredAt?: number) => {
    generations.forEach(name => storage.removeItem(name));
    keys.forEach(name => storage.removeItem(name));
    const base = readSnapshot(storage, key);
    if (expiredAt !== undefined && base && !base.generation && base.expiry >= expiredAt) {
        return false;
    }
    if (!base?.generation || storage.getItem(generationKey(key, base.generation)) === null ||
        (expiredAt !== undefined && base.expiry < expiredAt)) {
        storage.removeItem(key);
        return !!base && expiredAt !== undefined && base.expiry < expiredAt;
    }
    return false;
};

// Checkpoints are immutable. A different set after the base read means a writer
// published or retired a checkpoint during this read. Never use a torn snapshot.
const readCheckpoints = (storage: Storage, key: string, removedExpiredBase = false) => {
    const live = (snapshot?: ChatSnapshot) => !snapshot?.generation || storage.getItem(generationKey(key, snapshot.generation)) !== null;
    let observed = sharedKeys(storage, key);
    for (let attempt = 0; attempt < 3; attempt++) {
        const { keys } = observed;
        const snapshots = keys.map(name => readSnapshot(storage, name));
        const base = readSnapshot(storage, key);
        const orphaned: string[] = [];
        const active = snapshots.filter((snapshot, index) => {
            if (!live(snapshot)) {
                return false;
            }
            // Unmarked checkpoints predate the reservation protocol. A new checkpoint
            // can precede its base only while its own writer holds the reservation.
            if (!base && !removedExpiredBase && snapshot?.requiresBase && snapshot.generation) {
                const id = keys[index].slice(`${key}:checkpoint:`.length);
                if (!observed.generations.includes(writerPrefix(key) + id)) {
                    orphaned.push(generationKey(key, snapshot.generation));
                    return false;
                }
            }
            return true;
        });
        const activeBase = live(base) ? base : undefined;
        const current = sharedKeys(storage, key);
        const writersChanged = !base && (observed.generations.some(name => name.startsWith(writerPrefix(key)) && !current.generations.includes(name)) ||
            current.generations.some(name => name.startsWith(writerPrefix(key)) && !observed.generations.includes(name)));
        if (!writersChanged && current.keys.length === keys.length && current.keys.every(name => keys.includes(name)) && snapshots.every(Boolean)) {
            return { ...observed, snapshots: active, base: activeBase, orphaned };
        }
        observed = current;
    }
    throw new ChatCacheBusyError("Chat cache checkpoints changed during each read attempt.");
};

const readSharedChat = (storage: Storage, key: string, now: number, removedExpiredBase = false) => {
    const { keys, generations, snapshots, base, orphaned } = readCheckpoints(storage, key, removedExpiredBase);
    if (!keys.length) {
        return { keys, generations, cached: base };
    }
    const discardedIds = mergeDiscards(now, base, ...snapshots);
    let latest: ChatSnapshot | undefined;
    for (const snapshot of [base, ...snapshots]) {
        if (snapshot?.revision === undefined || discarded(snapshot.ids, snapshot.data, discardedIds)) {
            continue;
        }
        // A replacement can publish after several edits to the previous chat.
        // Order visible generations first, then compare edits within that order.
        const order = (snapshot.generationOrder ?? 0) - (latest?.generationOrder ?? 0);
        if (order < 0) {
            continue;
        }
        if (!latest || order > 0 || snapshot.revision > (latest.revision ?? 0) ||
            (snapshot.revision === latest.revision && snapshot.ids?.length &&
                (!latest.ids?.length || (snapshot.replacesChat && !latest.replacesChat)))) {
            latest = snapshot;
        }
    }
    if (base && base.expiry >= now && base.revision === undefined && typeof base.data === "string") {
        // Legacy writes have no generation. Reject the previous chat, not an
        // edit to the replacement or a new chat started by the legacy bundle.
        const state = parseCachedJson<ILiveChatWidgetContext>(base.data);
        const ids = chatKeys(state);
        if (state && !(latest?.replacedChatId && ids[0] === latest.replacedChatId) && !discarded(ids, base.data, discardedIds)) {
            latest = {
                ...base, ids, revision: latest?.revision, generation: latest?.generation,
                generationOrder: latest?.generationOrder, replacedChatId: latest?.replacedChatId
            };
        }
    }
    return { keys, generations, orphaned, cached: { ...(latest ?? { expiry: 0 }), discardedIds } };
};

const quotaExceeded = (error: unknown) => error instanceof DOMException && error.name === "QuotaExceededError";

// Writes can share an expiry. Compare the observed entry without retaining its contents.
const snapshotHash = (entry?: ChatSnapshot) => entry && Md5.init(JSON.stringify(entry));

// Only a reset can shrink to just its discard markers. A replacement needs its full context.
const saveLegacyChat = (storage: Storage, key: string, data: unknown, expiry: number, discardedIds: Record<string, number>,
    replacement?: { previous: ChatSnapshot; ids: string[] }) => {
    for (const compact of [false, true]) {
        const now = Date.now();
        const { cached } = readSharedChat(storage, key, now);
        if (!cached || expiry < now) {
            return;
        }
        if (cached.generation) {
            if (replacement) {
                return;
            }
            // Another tab upgraded the entry. Use the normal revision-guarded reset.
            return { generation: cached.generation, revision: (cached.revision ?? 0) + 1, expiry };
        }
        // Revision zero contributes discards but cannot outrank a checkpoint
        // published between this read and the base write, unlike an unversioned entry.
        const discards = mergeDiscards(now, cached, { discardedIds, expiry });
        const fallback = { revision: 0, discardedIds: Object.keys(discards).length ? discards : undefined };
        const ids = cached.ids ?? (typeof cached.data === "string" ? chatKeys(parseCachedJson(cached.data)) : []);
        if (discarded(replacement?.ids, data, discards)) {
            return;
        }
        if (fallback.discardedIds && ids.length && !discarded(ids, cached.data, discards) && !ids.some(id => replacement?.ids.includes(id))) {
            storage.setItem(key, JSON.stringify({ ...cached, ...fallback }));
            return;
        }
        if (replacement) {
            if (cached.expiry === replacement.previous.expiry && cached.data === replacement.previous.data) {
                storage.setItem(key, JSON.stringify({ data, expiry, ...fallback }));
            }
            return;
        }
        try {
            storage.setItem(key, JSON.stringify({ data: compact ? undefined : data, expiry, ...fallback }));
            return;
        } catch (error) {
            if (compact || !quotaExceeded(error)) {
                throw error;
            }
        }
    }
};

interface DefaultClientDataStore extends IContextDataStore {
    setData: (key: string, data: unknown, chat?: {
        ids: string[]; previousChatId?: string; discardedIds?: string[]; retry?: CheckpointRetry; expected?: RestoreBase
    }) => boolean | CheckpointRetry;
}

export const defaultClientDataStoreProvider = (cacheTtlinMins = 0, storageType: StorageType = StorageType.localStorage,
    observe?: (base: RestoreBase) => void): DefaultClientDataStore => {
    const ttlInMs = cacheTtlinMins * 60 * 1000;
    const readData = (item: ChatSnapshot) => {
        observe?.({ generation: item.generation, expiry: item.expiry, hadChat: !!item.ids?.length,
            legacyHash: item.generation ? undefined : snapshotHash(item) });
        return item.data;
    };

    const dataStoreProvider: DefaultClientDataStore = {
        setData: (key, data, update) => {
            const hostRetry = update?.retry?.hostWriterId ? update.retry : undefined;
            const sessionRetry = update?.retry?.sessionWriterId ? update.retry : undefined;
            const chat = update && { ...update, retry: hostRetry || sessionRetry ? undefined : update.retry };
            let committed = false;
            let suppressRetry = false;
            let pending: CheckpointRetry | undefined;
            let legacyBase: ChatSnapshot | undefined;
            let sessionWrite: { expiry: number; base?: ChatSnapshot } | undefined;
            let writer: string | undefined;
            let restoreRenewal: string | undefined;
            const releaseReservation = (name?: string) => {
                if (name) {
                    try {
                        localStorage.removeItem(name);
                    } catch (error) {
                        // Cleanup must not replace the guarded retry result with an untagged retry.
                        TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                            Event: TelemetryEvent.ClientDataStoreProviderFailed,
                            ExceptionDetails: error,
                            Description: "Unable to release a chat cache write reservation."
                        });
                    }
                }
            };
            const releaseWriter = () => {
                releaseReservation(writer);
                writer = undefined;
            };
            try {
                const storage = isCookieAllowed() ? (storageType === StorageType.localStorage ? localStorage : sessionStorage) : undefined;
                const hostKey = `${storageType}:${key}`;
                const started = Date.now();
                // Only the originating tab can compare its host posts. Other tabs receive a normal update.
                const echo = hostRetry && hostRetry.hostWriterId === hostWriterId ? hostRetry.snapshot : undefined;
                const sessionEcho = sessionRetry && sessionRetry.sessionWriterId === sessionWriterId ? sessionRetry.snapshot : undefined;
                const expiry = echo?.expiry ?? sessionEcho?.expiry ?? chat?.retry?.snapshot.expiry ?? started + ttlInMs;
                const sessionAttempt = sessionEcho && sessionRetries.get(key);
                if (sessionEcho) {
                    if (storageType !== StorageType.sessionStorage || !sessionAttempt || sessionAttempt.revision !== sessionEcho.revision) {
                        return true;
                    }
                    sessionRetries.delete(key);
                    if (!storage || expiry < started) {
                        return true;
                    }
                }
                if (echo && (expiry < started || hostSnapshots.get(hostKey)?.revision !== echo.revision)) {
                    return true;
                }
                const shared = storageType === StorageType.localStorage && !!chat;
                const id = storage && shared && !chat.retry?.id ? newGuid() : undefined;
                const expected = shared && chat.ids.length ? chat.expected : undefined;
                // Announce the write before reading a generation that expiry could retire.
                // Explicit removal can cancel this writer even while it reads the cache.
                if (storage && shared && key && chat.ids.length && !chat.retry?.id) {
                    const name = `${writerPrefix(key)}${id}`;
                    try {
                        // Expiry can run before the writer reservation. Pin the observed
                        // generation, never recreate it after explicit removal.
                        if (expected?.generation && expiry > expected.expiry) {
                            const renewal = `${generationKey(key, expected.generation)}:renewal:${id}`;
                            storage.setItem(renewal, String(expiry));
                            restoreRenewal = renewal;
                        }
                        storage.setItem(name, String(expiry));
                        writer = name;
                    } catch (error) {
                        TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                            Event: TelemetryEvent.ClientDataStoreProviderFailed,
                            ExceptionDetails: error,
                            Description: "Unable to reserve a chat cache write."
                        });
                    }
                }
                // Cleanup that started before the announcement can already own the
                // expired generation. Select a live one now, but keep the original TTL.
                const now = writer ? Date.now() : started;
                // Until the retry has a base, broadcast delivery would repeat the write as a new update.
                suppressRetry = !!(storage && chat && !sessionEcho);
                const { keys, generations, cached, orphaned } = storage && shared ? readSharedChat(storage, key, now) : {
                    keys: [], generations: [],
                    cached: storage ? (chat ? readSnapshot(storage, key) : undefined) : hostSnapshots.get(hostKey)
                };
                if (suppressRetry && !shared) {
                    sessionWrite = { expiry, base: cached };
                    suppressRetry = false;
                }
                // Native removeItem, clear and setItem bypass the widget's revision counter.
                if (sessionAttempt && sessionAttempt.baseHash !== snapshotHash(cached)) {
                    return true;
                }
                if (writer && (expiry < now || storage?.getItem(writer) === null)) {
                    return true;
                }
                if (storage && expected) {
                    const renewing = !cached && expected.expiry < now && restoreRenewal && writer &&
                        storage.getItem(generationKey(key, expected.generation)) !== null;
                    if (!renewing && (!cached || cached.generation !== expected.generation || (expected.hadChat && !cached.ids?.length) ||
                        (!expected.generation && snapshotHash(cached) !== expected.legacyHash))) {
                        expected.lost = true;
                        return true;
                    }
                }
                const current = cached && cached.expiry >= now ? cached : undefined;
                if (chat?.retry?.id) {
                    // Repair only the missing immutable checkpoint. Replaying setData as a new
                    // revision would overwrite later updates and extend the original expiry.
                    const { id, snapshot } = chat.retry;
                    const name = `${key}:checkpoint:${id}`;
                    if (storage && shared && cached && snapshot.generation &&
                        storage.getItem(generationKey(key, snapshot.generation)) !== null && !keys.some(slot => slot === name)) {
                        if (snapshot.expiry >= now && !discarded(snapshot.ids, snapshot.data ?? data, mergeDiscards(now, cached))) {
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
                        (!snapshot.generation && (chat.retry.legacyExpiry !== cached?.expiry || chat.retry.legacyHash !== snapshotHash(cached))) ||
                        snapshot.revision !== revision + 1 || snapshot.expiry < now) {
                        return true;
                    }
                }
                // Do not let an old tab restore a discarded chat or a delayed reset clear a newer chat.
                const currentIds = current?.ids ?? ((shared || chat?.discardedIds?.length) && typeof current?.data === "string"
                    ? chatKeys(parseCachedJson(current.data)) : []);
                let enrichedData: string | undefined;
                if (storage && shared && chat.previousChatId && currentIds.length &&
                    currentIds[0] !== chat.previousChatId && currentIds[0] !== chat.ids[0]) {
                    const edit = typeof current?.data === "string" && typeof data === "string" &&
                        reconcileReconnectEdit(parseCachedJson(current.data), parseCachedJson(data), chat.previousChatId);
                    if (!edit) {
                        return true;
                    }
                    enrichedData = JSON.stringify(edit);
                    chat.ids = chatKeys(edit);
                }
                if (shared && !chat.ids.length && chat.discardedIds?.length === 1 && typeof current?.data === "string" &&
                    enrichedReconnect(parseCachedJson(current.data), chat.discardedIds[0])) {
                    chat.discardedIds = [...chat.discardedIds, currentIds[0]];
                }
                const discardedIds = mergeDiscards(now, cached);
                const newDiscards = chat?.discardedIds?.filter(id => !discardedIds[id]) ?? [];
                if (storage && shared ? discarded(chat.ids, enrichedData ?? data, discardedIds) : chat?.ids.some(id => discardedIds[id])) {
                    // A shared rejection is final even if removal clears the discard markers before delivery.
                    return !!(storage && shared);
                }
                for (const id of newDiscards) {
                    discardedIds[id] = started + ttlInMs;
                }
                const delayedReset = current && chat?.discardedIds?.length && !chat.ids.length && currentIds.length &&
                    (storage && shared ? !discarded(currentIds, current.data, discardedIds) : !currentIds.some(id => chat.discardedIds?.includes(id)));
                if (delayedReset && !newDiscards.length) {
                    return !!(storage && shared);
                }
                const snapshot = {
                    expiry: delayedReset ? current.expiry : expiry,
                    ids: delayedReset ? currentIds : chat?.ids,
                    discardedIds: Object.keys(discardedIds).length ? discardedIds : undefined
                };
                if (!storage) {
                    if (!delayedReset) {
                        const type = storageType === StorageType.localStorage ? "localStorage" : "sessionStorage";
                        parent.postMessage({ key, data, type }, "*");
                    }
                    if (chat) {
                        if (storageType === StorageType.sessionStorage) {
                            sessionRetries.delete(key);
                        }
                        const revision = delayedReset ? current.revision : ++hostRevision;
                        hostSnapshots.set(hostKey, { ...snapshot, revision });
                        if (!delayedReset) {
                            hostWriterId ??= newGuid();
                            pending = { hostWriterId, snapshot: { revision, expiry } };
                        }
                    }
                } else if (key) {
                    let generation = cached?.generation;
                    if (shared) {
                        legacyBase = generation ? undefined : cached;
                        pending = {
                            legacyExpiry: legacyBase?.expiry,
                            snapshot: { generation, revision: revision + 1, expiry: snapshot.expiry }
                        };
                        suppressRetry = false;
                    }
                    // A reconnect can gain a token or request ID without changing chats.
                    const distinct = shared && currentIds.length && chat.ids.length && !chat.ids.some(id => currentIds.includes(id));
                    const rotating = distinct && chat.previousChatId === currentIds[0] && !newDiscards.length &&
                        currentIds.length === 1 && chat.ids.length === 1 && typeof current?.data === "string" && typeof data === "string" &&
                        parseCachedJson<ILiveChatWidgetContext>(current.data)?.appStates?.reconnectId &&
                        parseCachedJson<ILiveChatWidgetContext>(data)?.appStates?.reconnectId;
                    const replacesChat = distinct && !rotating;
                    const replacement = cached?.generation && replacesChat;
                    if (shared && (!generation || replacement || !current)) {
                        generation = newGuid();
                        const marker = generationKey(key, generation);
                        // Expiry cleanup can see this marker before either copy of the new chat.
                        try {
                            storage.setItem(marker, String(snapshot.expiry));
                        } catch (error) {
                            if (!quotaExceeded(error) || !current || current.generation ||
                                (!chat.ids.length && !newDiscards.length)) {
                                throw error;
                            }
                            const retry = saveLegacyChat(storage, key, enrichedData ?? data, expiry, discardedIds,
                                chat.ids.length ? { previous: current, ids: chat.ids } : undefined);
                            return retry ? dataStoreProvider.setData(key, data, { ...chat, retry: { snapshot: retry } }) : true;
                        }
                        // Removal cannot retire a generation that did not exist yet. Recheck
                        // the original entry after registration, before publishing either copy.
                        let latest: ChatSnapshot | undefined;
                        let registered: boolean;
                        try {
                            latest = readSharedChat(storage, key, now).cached;
                            registered = !!writer && storage.getItem(writer) !== null;
                        } catch (error) {
                            // An empty original slot cannot distinguish an intervening removal.
                            suppressRetry = !cached;
                            storage.removeItem(marker);
                            throw error;
                        }
                        const legacyChanged = !cached?.generation && (latest?.data !== cached?.data || latest?.expiry !== cached?.expiry);
                        // Expiry can clear the old entry during registration. Explicit
                        // removal also clears the writer, even before the new marker exists.
                        if (current) {
                            releaseWriter();
                        }
                        const expiredRefresh = registered && !latest && !current && cached?.ids?.some(id => chat.ids.includes(id));
                        if (!expiredRefresh && (latest?.generation !== cached?.generation || legacyChanged)) {
                            storage.removeItem(marker);
                            if (replacement && !chat.retry && !latest) {
                                const retry = { revision: 1, expiry: snapshot.expiry };
                                return dataStoreProvider.setData(key, data, { ...chat, retry: { snapshot: retry } });
                            }
                            // Retry only against the same legacy chat, not a recreation
                            // after removal. The retry guard pins the generation and revision.
                            const upgraded = registered && !cached?.generation && currentIds.length > 0 && latest?.ids?.[0] === currentIds[0] &&
                                !chat.ids.some(id => currentIds.includes(id));
                            if (latest?.generation && (upgraded || latest.ids?.some(id => currentIds.includes(id) && newDiscards.includes(id)))) {
                                const retry = { generation: latest.generation, revision: (latest.revision ?? 0) + 1, expiry: snapshot.expiry };
                                return dataStoreProvider.setData(key, data, { ...chat, retry: { snapshot: retry } });
                            }
                            return true;
                        }
                    }
                    const metadata = {
                        ...snapshot,
                        generation,
                        generationOrder: replacesChat ? (cached?.generationOrder ?? 0) + 1 : cached?.generationOrder,
                        replacedChatId: replacesChat ? currentIds[0] : current?.replacedChatId,
                        requiresBase: shared || undefined,
                        // A delayed cleanup adds markers without changing the payload's ordering.
                        replacesChat: delayedReset ? current.replacesChat : replacesChat || undefined,
                        revision: shared ? revision + (delayedReset ? 0 : 1) : undefined
                    };
                    const item = { data: delayedReset ? current.data : enrichedData ?? data, ...metadata };
                    const strItem = JSON.stringify(item);
                    const checkpoint = `${key}:checkpoint:${id}`;
                    // Reserve a live generation until the refreshed base is visible. Never
                    // recreate the generation itself: explicit removal must fence this write.
                    const renewal = !restoreRenewal && shared && current?.generation && !replacement && chat.ids.length && snapshot.expiry > current.expiry
                        ? `${generationKey(key, generation)}:renewal:${id}` : undefined;
                    let checkpointSaved = false;
                    if (shared && ((!current && writer) || renewal)) {
                        try {
                            if (renewal) {
                                storage.setItem(renewal, String(snapshot.expiry));
                                releaseWriter();
                            } else {
                                // Expiry may already have selected the base for deletion.
                                storage.setItem(checkpoint, strItem);
                                checkpointSaved = true;
                            }
                        } catch (error) {
                            // Replacing the base can still fit when a new key exceeds quota.
                            TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                                Event: TelemetryEvent.ClientDataStoreProviderFailed,
                                ExceptionDetails: error,
                                Description: "Unable to update the chat cache checkpoints."
                            });
                        }
                    }
                    try {
                        storage.setItem(key, strItem);
                    } catch (error) {
                        if (shared && generation && generation !== cached?.generation) {
                            const marker = generationKey(key, generation);
                            if (checkpointSaved) {
                                // Withdraw our only public copy before checking for another writer.
                                // A removed or adopted generation must not retry into an empty slot.
                                suppressRetry = true;
                                storage.removeItem(checkpoint);
                                releaseWriter();
                                const remaining = readCheckpoints(storage, key);
                                if (!remaining.generations.includes(marker) || remaining.base?.generation === generation ||
                                    remaining.snapshots.some(snapshot => snapshot?.generation === generation) ||
                                    remaining.generations.some(name => name.startsWith(writerPrefix(key)) || name.startsWith(`${marker}:renewal:`))) {
                                    throw error;
                                }
                                suppressRetry = remaining.base?.generation !== cached?.generation || remaining.keys.some(name => !keys.includes(name));
                            }
                            storage.removeItem(marker);
                        }
                        throw error;
                    } finally {
                        if (renewal) {
                            storage.removeItem(renewal);
                        }
                    }
                    committed = true;
                    if (storageType === StorageType.sessionStorage) {
                        sessionRetries.delete(key);
                    }
                    hostSnapshots.delete(hostKey);
                    if (shared && !checkpointSaved) {
                        // Cleanup can retire A while B is about to publish. Retry B only
                        // into an empty cache, never after its own base was removed.
                        if (replacement && !chat.retry && storage.getItem(generationKey(key, generation)) === null && storage.getItem(key) === strItem) {
                            const retry = { revision: 1, expiry: snapshot.expiry };
                            return dataStoreProvider.setData(key, data, { ...chat, retry: { snapshot: retry } });
                        }
                        // A cleanup or enriched edit can differ from the broadcast payload.
                        pending = { id, snapshot: delayedReset || enrichedData ? item : metadata };
                        storage.setItem(checkpoint, strItem);
                    }
                    if (shared) {
                        pending = undefined;
                        if (!current) {
                            // A new chat in an expired slot supersedes a paused renewal,
                            // whether or not another tab already removed the expired base.
                            for (const name of generations) {
                                if (orphaned?.includes(name) || Number(storage.getItem(name)) < now) {
                                    storage.removeItem(name);
                                }
                            }
                        }
                        keys.forEach(name => storage.removeItem(name));
                    }
                }
            } catch (error) {
                if (legacyBase && pending && !pending.id && !suppressRetry) {
                    pending.legacyHash = snapshotHash(legacyBase);
                }
                if (sessionWrite) {
                    sessionWriterId ??= newGuid();
                    sessionRetries.set(key, { revision: ++sessionRevision, baseHash: snapshotHash(sessionWrite.base) });
                    pending = { sessionWriterId, snapshot: { revision: sessionRevision, expiry: sessionWrite.expiry } };
                }
                TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                    Event: TelemetryEvent.ClientDataStoreProviderFailed,
                    ExceptionDetails: error,
                    Description: committed || chat?.retry ? "Unable to update the chat cache checkpoints." : "Unable to store data in the client cache."
                });
            } finally {
                releaseWriter();
                releaseReservation(restoreRenewal);
            }
            return suppressRetry || (pending ?? committed);
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        getData: (key: any) => {
            if (isCookieAllowed()) {
                const storage = storageType === StorageType.localStorage ? localStorage : sessionStorage;
                const now = Date.now();
                const { keys, generations, cached: itemInJson, orphaned } = storageType === StorageType.localStorage
                    ? readSharedChat(storage, key, now) : { keys: [], generations: [], cached: readSnapshot(storage, key) };
                // A reload can race the first checkpoint. Only readers defer, not the writer itself.
                if (!itemInJson?.data && generations.some(name => name.startsWith(writerPrefix(key)) && Number(storage.getItem(name) ?? Infinity) >= now)) {
                    throw new ChatCacheBusyError("The first chat cache write is in progress.");
                }
                if (itemInJson) {
                    if (now > itemInJson.expiry) {
                        if (!Object.keys(mergeDiscards(now, itemInJson)).length) {
                            if (storageType === StorageType.localStorage) {
                                // Retire the expired chat and obsolete markers, not a pending replacement.
                                const expired = generationKey(key, itemInJson.generation);
                                // A reservation that disappeared since the read can already have published its base.
                                const renewing = generations.some(name => (name.startsWith(writerPrefix(key)) || name.startsWith(`${expired}:renewal:`)) &&
                                    Number(storage.getItem(name) ?? Infinity) >= now);
                                const retired = generations.filter(name => name === expired ? !renewing :
                                    orphaned?.includes(name) || Number(storage.getItem(name)) < now);
                                const removed = removeSharedChat(storage, key, { keys, generations: retired }, now);
                                // Another tab can publish a replacement during removal.
                                const afterRemoval = Date.now();
                                const replacement = readSharedChat(storage, key, afterRemoval, removed).cached;
                                // Expiry can delete a base published between the final read and removeItem.
                                // Restore that copy only for this cleanup, never on an ordinary missing-base read.
                                if (removed && replacement?.requiresBase && replacement.expiry >= afterRemoval && storage.getItem(key) === null) {
                                    storage.setItem(key, JSON.stringify(replacement));
                                }
                                return replacement && replacement.expiry >= afterRemoval ? readData(replacement) : null;
                            }
                            storage.removeItem(key);
                        }
                        return null;
                    }
                    return readData(itemInJson);
                }
            } else {
                // get data from in memory db when cookie is disabled
                return inMemoryDataStore().getData(key);
            }
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        removeData: (key: any) => {
            hostSnapshots.delete(`${storageType}:${key}`);
            if (storageType === StorageType.sessionStorage) {
                sessionRetries.delete(key);
            }
            if (isCookieAllowed()) {
                if (key) {
                    if (storageType === StorageType.localStorage) {
                        removeSharedChat(localStorage, key, sharedKeys(localStorage, key));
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