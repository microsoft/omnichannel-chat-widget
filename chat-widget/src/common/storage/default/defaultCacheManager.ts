import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import type { ICustomEvent } from "@microsoft/omnichannel-chat-components/lib/types/interfaces/ICustomEvent";
import { StorageType } from "../../Constants";
import { defaultClientDataStoreProvider, isCookieAllowed } from "./defaultClientDataStoreProvider";
import { newGuid } from "../../utils";

export class defaultCacheManager {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    public static InternalCache: any = {};
}

let sessionWriterId: string | undefined;
type RestoreEvent = ICustomEvent & { restoreWriterId?: string };

export const registerBroadcastServiceForStorage = (widgetCacheId: string, ttlInMins: number, storageType: StorageType) => {
    const save = (message: ICustomEvent) => {
        try {
            defaultClientDataStoreProvider(ttlInMins, storageType).setData(widgetCacheId, JSON.stringify(message.payload));
            return true;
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

    return (message: ICustomEvent): RestoreEvent => {
        // The page can unload before delivery. Do not let an older echo overwrite this snapshot.
        if (message.eventName !== widgetCacheId || !isCookieAllowed() || !save(message)) {
            return message;
        }
        return { ...message, restoreWriterId: writerId() };
    };
};