import { ConfirmationState, ConversationEndEntity, ConversationMode } from "../../../common/Constants";
import { ConversationState } from "../../../contexts/common/ConversationState";
import type { Dispatch } from "react";
import type { ExtendedChatConfig } from "../../webchatcontainerstateful/interfaces/IExtendedChatConffig";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";

type PersistentChatConfig = Pick<ExtendedChatConfig, "LiveWSAndLiveChatEngJoin" | "LcwFcbConfiguration">;

export const canCustomerEndPersistentChat = (config: PersistentChatConfig | undefined): boolean =>
    config?.LiveWSAndLiveChatEngJoin?.msdyn_enablecustomerclosepersistentchat?.toString().toLowerCase() === "true" &&
    config?.LcwFcbConfiguration?.lcwPersistentChatCustomerEndEnabled?.toString().toLowerCase() === "true";

export const minimizePersistentChatOnClose = (state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>): boolean => {
    const config = state.domainStates.liveChatConfig;
    if (config?.LiveWSAndLiveChatEngJoin?.msdyn_conversationmode?.toString() !== ConversationMode.Persistent ||
        canCustomerEndPersistentChat(config) ||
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
