import { BroadcastService } from "@microsoft/omnichannel-chat-components";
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
type RestoreEvent = ICustomEvent & { restoreWriterId?: string; discardedIds?: string[] };

export const registerBroadcastServiceForStorage = (widgetCacheId: string, ttlInMins: number, storageType: StorageType) => {
    const save = (message: RestoreEvent, direct = false) => {
        try {
            // A cleanup can still carry the old chat token. It is not a replacement chat.
            const reset = message.discardedIds?.length && !message.payload?.domainStates?.liveChatContext;
            return defaultClientDataStoreProvider(ttlInMins, storageType).setData(widgetCacheId, JSON.stringify(message.payload), {
                ids: reset ? [] : chatKeys(message.payload), discardedIds: message.discardedIds, direct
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

    return (message: RestoreEvent, discarded?: ILiveChatWidgetContext, reconnectId?: string): RestoreEvent => {
        // The page can unload before delivery. Do not let an older echo overwrite this snapshot.
        if (message.eventName !== widgetCacheId) {
            return message;
        }
        // A reconnect-only restore can publish a refreshed ID before sign-out clears it.
        const discardedIds = chatKeys(discarded, reconnectId);
        const event = discardedIds.length ? { ...message, discardedIds } : message;
        return save(event, true) ? { ...event, restoreWriterId: writerId() } : event;
    };
};