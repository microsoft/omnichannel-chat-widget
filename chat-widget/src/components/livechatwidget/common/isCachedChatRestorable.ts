import { ConversationState } from "../../../contexts/common/ConversationState";
import { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { StartChatFailureType } from "../../../contexts/common/StartChatFailureType";
import { isUndefinedOrEmpty } from "../../../common/utils";

/**
 * Returns true when the cached liveChatContext must be restored on widget load.
 *
 * A restore that failed with ConversationDetailsRetrievalFailure leaves the widget in Error (or Loading when
 * hideErrorUIPane is set), but the conversation can still be live. Such a context stays restorable, and the
 * restore pre-check decides again with a new conversation details lookup.
 */
export const isCachedChatRestorable = (state: ILiveChatWidgetContext): boolean => {
    if (isUndefinedOrEmpty(state?.domainStates?.liveChatContext)) {
        return false;
    }

    const conversationState = state?.appStates?.conversationState;
    if (conversationState === ConversationState.Active) {
        return true;
    }

    return (conversationState === ConversationState.Error || conversationState === ConversationState.Loading) &&
        state?.domainStates?.startChatFailureType === StartChatFailureType.ConversationDetailsRetrievalFailure;
};
