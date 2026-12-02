import { ConfirmationState, ConversationEndEntity, ConversationMode } from "../../../common/Constants";
import { ConversationState } from "../../../contexts/common/ConversationState";
import type { Dispatch } from "react";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { executeReducer } from "../../../contexts/createReducer";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { BroadcastEvent, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";

export const minimizePersistentChatOnClose = (renderedState: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>): boolean => {
    const state = executeReducer(renderedState, { type: LiveChatWidgetActionType.GET_IN_MEMORY_STATE, payload: null });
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
    // Legacy hosts use this name for iframe sizing. Without a telemetry payload,
    // it is a host signal only, not a synthetic minimize-button click.
    BroadcastService.postMessage({ eventName: TelemetryEvent.HeaderMinimizeButtonClicked });
    // Popouts have no launcher; let the host close their window without ending the conversation.
    if (state.appStates.hideStartChatButton === true) {
        BroadcastService.postMessage({ eventName: BroadcastEvent.CloseChat });
    }
    return true;
};
