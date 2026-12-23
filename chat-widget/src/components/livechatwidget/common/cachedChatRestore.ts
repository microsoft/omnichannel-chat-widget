import { ChatCacheReadError, getStateFromCache, getWidgetCacheIdfromProps } from "../../../common/utils";
import { LogLevel, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";
import { defaultClientDataStoreProvider, isCookieAllowed } from "../../../common/storage/default/defaultClientDataStoreProvider";

import { ConversationState } from "../../../contexts/common/ConversationState";
import type { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import type { IContextDataStore } from "../../../common/interfaces/IContextDataStore";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import type { ILiveChatWidgetProps } from "../interfaces/ILiveChatWidgetProps";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import type { RestoreBase } from "../../../common/storage/default/defaultClientDataStoreProvider";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";
import { chatKeys } from "../../../common/storage/default/chatKeys";

export interface StartCache {
    key: string;
    state?: ILiveChatWidgetContext | null;
}

// An empty cache permits a fresh start. A busy cache cannot establish ownership.
export const readStartCache = (key: string, store?: IContextDataStore, defer: "busy" | "required" = "busy"): StartCache | undefined => {
    try {
        return { key, state: getStateFromCache(key, store, defer) };
    } catch (error) {
        if (!(error instanceof ChatCacheReadError)) {
            throw error;
        }
        TelemetryHelper.logConfigDataEvent(LogLevel.WARN, {
            Event: TelemetryEvent.ClientDataStoreProviderFailed,
            Description: "Chat start deferred because the chat cache could not be read."
        });
        return undefined;
    }
};

// Only a successful read of a shared store can prove removal. Sign-out temporarily saves Loading without IDs.
export const readRestoreCache = (props: ILiveChatWidgetProps) => {
    if (!props.contextDataStore && (props.useSessionStorage || !isCookieAllowed())) {
        return { status: "uncoordinated" } as const;
    }
    let base: RestoreBase | undefined;
    const store = props.contextDataStore ?? defaultClientDataStoreProvider(0, undefined, observed => { base = observed; });
    const snapshot = readStartCache(getWidgetCacheIdfromProps(props), store);
    if (!snapshot) {
        return { status: "busy" } as const;
    }
    const current = snapshot.state;
    if (current === null) {
        return { status: "unavailable" } as const;
    }
    if (!current || (current.appStates?.conversationState === ConversationState.Closed && !chatKeys(current).length)) {
        return { status: "reset" } as const;
    }
    return { status: "current", current, base } as const;
};

export const cachedChatRestores = new WeakMap<FacadeChatSDK, {
    saved: ILiveChatWidgetContext;
    fromAnotherTab?: boolean;
    cancelled?: "sdkCleanupPending" | "sdkCleanupHandled";
    ownershipLoss?: "busy" | "conflict" | "superseded";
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
