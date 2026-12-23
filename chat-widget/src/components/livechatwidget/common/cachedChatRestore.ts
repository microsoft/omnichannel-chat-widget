import { ChatCacheBusyError, getStateFromCache } from "../../../common/utils";
import { LogLevel, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";

import type { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import type { IContextDataStore } from "../../../common/interfaces/IContextDataStore";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";

export interface StartCache {
    key: string;
    state?: ILiveChatWidgetContext | null;
}

// An empty cache permits a fresh start. A busy cache cannot establish ownership.
export const readStartCache = (key: string, store?: IContextDataStore): StartCache | undefined => {
    try {
        return { key, state: getStateFromCache(key, store, true) };
    } catch (error) {
        if (!(error instanceof ChatCacheBusyError)) {
            throw error;
        }
        TelemetryHelper.logConfigDataEvent(LogLevel.WARN, {
            Event: TelemetryEvent.ClientDataStoreProviderFailed,
            Description: "Chat start deferred because the chat cache changed during the read."
        });
        return undefined;
    }
};

export const cachedChatRestores = new WeakMap<FacadeChatSDK, {
    saved: ILiveChatWidgetContext;
    fromAnotherTab?: boolean;
    cancelled?: "sdkCleanupPending" | "sdkCleanupHandled";
    ownershipLoss?: "busy" | "superseded";
    discarded?: boolean;
    discardedReconnectId?: string;
}>();

// A late restore cannot install the other tab's state until the SDK accepts the reconnect.
// Track actions at dispatch time, including those batched with the final SET_WIDGET_STATE.
export const trackRestoreAction = (facade: FacadeChatSDK, { type, payload }: ILiveChatWidgetAction) => {
    const restore = cachedChatRestores.get(facade);
    if (!restore?.fromAnotherTab || restore.discarded || restore.cancelled) {
        return;
    }
    const { saved } = restore;
    switch (type) {
        case LiveChatWidgetActionType.SET_CUSTOM_CONTEXT:
            restore.saved = { ...saved, domainStates: { ...saved.domainStates, customContext: payload } };
            break;
        case LiveChatWidgetActionType.SET_MINIMIZED:
            restore.saved = { ...saved, appStates: { ...saved.appStates, isMinimized: payload } };
            break;
        case LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT:
            restore.saved = { ...saved, appStates: { ...saved.appStates, unreadMessageCount: payload } };
            break;
        case LiveChatWidgetActionType.SET_USER_AUTHENTICATED:
            restore.saved = { ...saved, appStates: { ...saved.appStates, isUserAuthenticated: payload } };
            break;
        case LiveChatWidgetActionType.SET_CHAT_DISCONNECT_EVENT_RECEIVED:
            restore.saved = { ...saved, appStates: { ...saved.appStates, chatDisconnectEventReceived: payload } };
            break;
    }
};
