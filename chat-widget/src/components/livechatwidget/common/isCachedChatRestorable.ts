import { ConversationState } from "../../../contexts/common/ConversationState";
import type { Dispatch } from "react";
import type { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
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

// A second tab can start the retry without the saved context in its local state.
export const preserveLookupRetry = (dispatch: Dispatch<ILiveChatWidgetAction>, persistedState?: ILiveChatWidgetContext) => {
    if (persistedState?.domainStates?.liveChatContext) {
        dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: persistedState.domainStates.liveChatContext });
        if (persistedState.appStates?.isUserAuthenticated === true) {
            dispatch({ type: LiveChatWidgetActionType.SET_USER_AUTHENTICATED, payload: true });
        }
    }
    dispatch({ type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE, payload: StartChatFailureType.ConversationDetailsRetrievalFailure });
};
