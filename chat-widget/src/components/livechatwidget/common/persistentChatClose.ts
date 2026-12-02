import { ConfirmationState, ConversationEndEntity, ConversationMode } from "../../../common/Constants";
import { ConversationState } from "../../../contexts/common/ConversationState";
import type { Dispatch } from "react";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { executeReducer } from "../../../contexts/createReducer";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { BroadcastEvent, LogLevel, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";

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
    // The host uses this event to resize the iframe and notify custom launchers.
    TelemetryHelper.logActionEventToAllTelemetry(LogLevel.INFO, {
        Event: TelemetryEvent.HeaderMinimizeButtonClicked,
        Description: "Persistent chat Close minimized the widget."
    });
    TelemetryHelper.logActionEventToAllTelemetry(LogLevel.INFO, {
        Event: TelemetryEvent.MinimizeChatActionCompleted,
        Description: "Persistent chat minimized without ending the conversation."
    });
    // Popouts have no launcher; let the host close their window without ending the conversation.
    if (state.appStates.hideStartChatButton === true) {
        BroadcastService.postMessage({ eventName: BroadcastEvent.CloseChat });
    }
    return true;
};
