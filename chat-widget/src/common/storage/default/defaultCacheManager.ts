import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import type { CheckpointRetry, RestoreBase } from "./defaultClientDataStoreProvider";
import type { ICustomEvent } from "@microsoft/omnichannel-chat-components/lib/types/interfaces/ICustomEvent";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { StorageType } from "../../Constants";
import { chatKeys } from "./chatKeys";
import { defaultClientDataStoreProvider } from "./defaultClientDataStoreProvider";
import { newGuid } from "../../utils";

export class defaultCacheManager {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    public static InternalCache: any = {};
}

let sessionWriterId: string | undefined;
type RestoreEvent = ICustomEvent & { restoreWriterId?: string; previousChatId?: string; discardedIds?: string[]; retryCheckpoint?: CheckpointRetry };

export const registerBroadcastServiceForStorage = (widgetCacheId: string, ttlInMins: number, storageType: StorageType) => {
    const save = (message: RestoreEvent, expected?: RestoreBase) => {
        try {
            // A cleanup can still carry the old chat token. It is not a replacement chat.
            const reset = message.discardedIds?.length && !message.payload?.domainStates?.liveChatContext;
            return defaultClientDataStoreProvider(ttlInMins, storageType).setData(widgetCacheId, JSON.stringify(message.payload), {
                ids: reset ? [] : chatKeys(message.payload), previousChatId: message.previousChatId,
                discardedIds: message.discardedIds, retry: message.retryCheckpoint, expected
            });
        } catch (error) {
            console.error("Error in setting data to localstorage", error);
            return false;
        }
    };

    // Tabs share local storage, but each tab must still receive updates to its own session storage.
    const writerId = () => storageType === StorageType.localStorage ? widgetCacheId : (sessionWriterId ??= newGuid());
    BroadcastService.getMessageByEventName(widgetCacheId).subscribe((message: RestoreEvent) => {
        if (!message.restoreWriterId || message.restoreWriterId !== writerId()) {
            save(message);
        }
    });

    return (message: RestoreEvent, discarded?: ILiveChatWidgetContext, reconnectId?: string, expected?: RestoreBase): RestoreEvent => {
        // The page can unload before delivery. Do not let an older echo overwrite this snapshot.
        if (message.eventName !== widgetCacheId) {
            return message;
        }
        // A reconnect-only restore can publish a refreshed ID before sign-out clears it.
        const discardedIds = chatKeys(discarded, reconnectId);
        const event = discardedIds.length
            ? { ...message, discardedIds: [...new Set([...(message.discardedIds ?? []), ...discardedIds])] }
            : message;
        const result = save(event, expected);
        if (typeof result === "object") {
            return { ...event, retryCheckpoint: result };
        }
        return result ? { ...event, restoreWriterId: writerId() } : event;
    };
};