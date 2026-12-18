import type { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";

export const cachedChatRestores = new WeakMap<FacadeChatSDK, {
    saved: ILiveChatWidgetContext;
    fromAnotherTab?: boolean;
    cancelled?: "sdkCleanupPending" | "sdkCleanupHandled";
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
