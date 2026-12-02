import { ConfirmationState, ConversationEndEntity, ConversationMode } from "../../../common/Constants";
import { ConversationState } from "../../../contexts/common/ConversationState";
import type { Dispatch } from "react";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";

export const minimizePersistentChatOnClose = (state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>): boolean => {
    const config = state.domainStates.liveChatConfig;
    // Customer End is v3-only; v2 Close must keep a live persistent conversation active.
    if (config?.LiveWSAndLiveChatEngJoin?.msdyn_conversationmode?.toString() !== ConversationMode.Persistent ||
        state.appStates.conversationState !== ConversationState.Active ||
        state.appStates.conversationEndedBy !== ConversationEndEntity.NotSet ||
        state.appStates.chatDisconnectEventReceived ||
        state.appStates.isConversationalSurvey ||
        state.appStates.startChatFailed) {
        return false;
    }

    dispatch({ type: LiveChatWidgetActionType.SET_SHOW_CONFIRMATION, payload: false });
    dispatch({ type: LiveChatWidgetActionType.SET_CONFIRMATION_STATE, payload: ConfirmationState.NotSet });
    dispatch({ type: LiveChatWidgetActionType.SET_MINIMIZED, payload: true });
    dispatch({ type: LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT, payload: 0 });
    return true;
};
