import { BroadcastEvent, LogLevel, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";
import { ConfirmationState, Constants, ConversationEndEntity, LiveWorkItemState, ParticipantType, PrepareEndChatDescriptionConstants } from "../../../common/Constants";
import { getConversationDetailsCall, getWidgetEndChatEventName } from "../../../common/utils";
import { getPostChatContext, initiatePostChat } from "./renderSurveyHelpers";

import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ConversationState } from "../../../contexts/common/ConversationState";
import { Dispatch } from "react";
import EndChatOptionalParams from "@microsoft/omnichannel-chat-sdk/lib/core/EndChatOptionalParams";
import { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { ILiveChatWidgetProps } from "../interfaces/ILiveChatWidgetProps";
import { LazyLoadHandler } from "../../webchatcontainerstateful/webchatcontroller/middlewares/renderingmiddlewares/activities/LazyLoadActivity";
import { resetActivityMiddlewareCache } from "../../webchatcontainerstateful/webchatcontroller/middlewares/renderingmiddlewares/activityMiddleware";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { NotificationHandler } from "../../webchatcontainerstateful/webchatcontroller/notification/NotificationHandler";
import { NotificationScenarios } from "../../webchatcontainerstateful/webchatcontroller/enums/NotificationScenarios";
import { StyleOptions } from "botframework-webchat";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";
import { TelemetryManager } from "../../../common/telemetry/TelemetryManager";
import { WebChatStoreLoader } from "../../webchatcontainerstateful/webchatcontroller/WebChatStoreLoader";
import { cachedChatRestores } from "./cachedChatRestore";
import { defaultWebChatContainerStatefulProps } from "../../webchatcontainerstateful/common/defaultProps/defaultWebChatContainerStatefulProps";
import { executeReducer } from "../../../contexts/createReducer";
import { isPersistentEnabled } from "./reconnectChatHelper";
import { uuidv4 } from "@microsoft/omnichannel-chat-sdk";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prepareEndChat = async (props: ILiveChatWidgetProps, facadeChatSDK: FacadeChatSDK, state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, setWebChatStyles: any, adapter: any) => {
    try {
        const { chatConfig } = props;

        // Use Case: If call is ongoing, end the call by simulating end call button click
        endVoiceVideoCallIfOngoing(facadeChatSDK, dispatch);

        const conversationDetails = await getConversationDetailsCall(facadeChatSDK);

        // Use Case: When post chat is not configured
        if (conversationDetails?.canRenderPostChat?.toLowerCase() === Constants.false) {
            // If ended by customer, just close chat
            if (state?.appStates?.conversationEndedBy === ConversationEndEntity.Customer) {
                TelemetryHelper.logSDKEvent(LogLevel.INFO, {
                    Event: TelemetryEvent.PrepareEndChat,
                    Description: PrepareEndChatDescriptionConstants.ConversationEndedByCustomerWithoutPostChat
                });
                await endChat(props, facadeChatSDK, state, dispatch, setAdapter, setWebChatStyles, adapter, false, false, true);
                return;
            }

            // Use Case: If ended by Agent, stay chat in InActive state
            const isConversationalSurveyEnabled = state.appStates.isConversationalSurveyEnabled;
            if (isConversationalSurveyEnabled && (state?.appStates?.conversationEndedBy === ConversationEndEntity.Agent ||
                state?.appStates?.conversationEndedBy === ConversationEndEntity.Bot)) {
                dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.InActive });
            }
            return;
        }

        // Register post chat participant type
        if (conversationDetails?.participantType === ParticipantType.Bot || conversationDetails?.participantType === ParticipantType.User) {
            dispatch({ type: LiveChatWidgetActionType.SET_POST_CHAT_PARTICIPANT_TYPE, payload: conversationDetails?.participantType });
        }

        // Use Case: Can render post chat scenarios
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const postchatContext: any = await getPostChatContext(facadeChatSDK, state, dispatch) ?? state?.domainStates?.postChatContext;

        if (postchatContext === undefined) {

            BroadcastService.postMessage({
                eventName: BroadcastEvent.OnWidgetError,
                payload: {
                    errorMessage: "Widget did not display post chat survey as getPostChatContext returned undefined."
                }
            });
            
            // For Customer intiated conversations, just close chat widget
            if (state?.appStates?.conversationEndedBy === ConversationEndEntity.Customer) {
                TelemetryHelper.logSDKEvent(LogLevel.INFO, {
                    Event: TelemetryEvent.PrepareEndChat,
                    Description: PrepareEndChatDescriptionConstants.ConversationEndedByCustomerWithInvalidPostChat
                });
                await endChat(props, facadeChatSDK, state, dispatch, setAdapter, setWebChatStyles, adapter, false, false, true);
                return;
            }

            //For agent initiated end chat, allow to download transcript
            dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.InActive });
            return;
        }

        // Log PrepareEndChat if conversation ended by customer (bot and agent cases are handled in LiveChatWidgetStateful.tsx)
        if (state?.appStates?.conversationEndedBy) {
            TelemetryHelper.logSDKEvent(LogLevel.INFO, {
                Event: TelemetryEvent.PrepareEndChat,
                Description: `${PrepareEndChatDescriptionConstants.ConversationEndedByCustomerWithInvalidPostChat} ${state?.appStates?.conversationEndedBy}.`
            });
        }

        const persistentEnabled = isPersistentEnabled(chatConfig);
        const { appStates } = executeReducer(state, { type: LiveChatWidgetActionType.GET_IN_MEMORY_STATE, payload: undefined });
        const endedByCustomer = appStates?.conversationEndedBy === "Customer";

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const commonParams: [ILiveChatWidgetProps, FacadeChatSDK, ILiveChatWidgetContext, Dispatch<ILiveChatWidgetAction>, any, any, any] = [props, facadeChatSDK, state, dispatch, setAdapter, setWebChatStyles, adapter];

        if (persistentEnabled && endedByCustomer) {
            await endChat(...commonParams, true, false, true);
        } else {
            await endChat(...commonParams, false, true, true);

            if (postchatContext) {
                await initiatePostChat(props, conversationDetails, state, dispatch, postchatContext);
                return;
            }
        }

    } catch (error) {
        TelemetryHelper.logActionEvent(LogLevel.ERROR, {
            Event: TelemetryEvent.EndChatFailed,
            ExceptionDetails: {
                exception: JSON.stringify(error)
            }
        });

        //Close chat widget for any failure in embedded to allow to show start chat button
        if (props.controlProps?.hideStartChatButton === false) {
            TelemetryHelper.logSDKEvent(LogLevel.INFO, {
                Event: TelemetryEvent.PrepareEndChat,
                Description: PrepareEndChatDescriptionConstants.PrepareEndChatError
            });
            await endChat(props, facadeChatSDK, state, dispatch, setAdapter, setWebChatStyles, adapter, false, false, true);
        }
    }
    finally {
        //Chat token clean up
        await chatTokenCleanUp(dispatch);
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const endChat = async (props: ILiveChatWidgetProps, facadeChatSDK: any, state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, setWebChatStyles: any, adapter: any,
    skipEndChatSDK?: boolean, skipCloseChat?: boolean, postMessageToOtherTab?: boolean) => {

    const endSdkChat = !skipEndChatSDK && !!facadeChatSDK?.getChatSDK()?.conversation;
    // Post-chat keeps the widget open, but the restore must stop before the first SDK await.
    const restore = cachedChatRestores.get(facadeChatSDK);
    if (restore && endSdkChat) {
        restore.cancelled = "sdkCleanupHandled";
    } else if (restore && (!skipEndChatSDK || !skipCloseChat)) {
        restore.cancelled ??= "sdkCleanupPending";
    }

    if (endSdkChat) {
        const inMemoryState = executeReducer(state, { type: LiveChatWidgetActionType.GET_IN_MEMORY_STATE, payload: null });
        let isSessionEnded = inMemoryState?.appStates?.chatDisconnectEventReceived;
        if (!isSessionEnded) {
            // double check by fetching the latest conversation details
            const conversationDetails = await getConversationDetailsCall(facadeChatSDK);
            if (conversationDetails?.state === LiveWorkItemState.WrapUp || conversationDetails?.state === LiveWorkItemState.Closed) {
                TelemetryHelper.logActionEvent(LogLevel.INFO, {
                    Event: TelemetryEvent.ChatDisconnectThreadEventReceived,
                    Description: "Checking conversation details upon endChat. Chat disconnected.",
                    CustomProperties: {
                        conversationDetails
                    }
                });
                isSessionEnded = true;
            }
        }
        const endChatOptionalParameters : EndChatOptionalParams = {
            isSessionEnded
        };

        try {
            TelemetryHelper.logSDKEvent(LogLevel.INFO, {
                Event: TelemetryEvent.EndChatSDKCall
            });
            await facadeChatSDK?.endChat(endChatOptionalParameters);
        } catch (ex) {

            // if the chat was disconnected or ended by the agent, we don't want to log the error
            if (!inMemoryState?.appStates?.chatDisconnectEventReceived) {
                TelemetryHelper.logSDKEvent(LogLevel.ERROR, {
                    Event: TelemetryEvent.EndChatSDKCallFailed,
                    ExceptionDetails: {
                        exception: ex
                    }
                });
            } else {
                TelemetryHelper.logSDKEvent(LogLevel.WARN, {
                    Event: TelemetryEvent.DisconnectEndChatSDKCallFailed,
                    ExceptionDetails: {
                        exception: ex
                    }
                });
            }

            postMessageToOtherTab = false;
        } finally {
            endChatStateCleanUp(dispatch);
            facadeChatSDK.destroy();
        }
    }

    //moving logic below to before processing skipCloseChat logic to avoid race conditions of postMessage for endChatEvent for other tabs vs postMessage for CloseChat
    //TODO: clarify if this postMessageToOtherTab actually works in production.
    if (postMessageToOtherTab) {
        const endChatEventName = await getEndChatEventName(facadeChatSDK, props);
        BroadcastService.postMessage({
            eventName: endChatEventName,
            payload: {
                runtimeId: TelemetryManager.InternalTelemetryData.lcwRuntimeId
            }
        });
    }

    if (!skipCloseChat) {
        try {
            adapter?.end();
            setAdapter(undefined);
            setWebChatStyles({ ...defaultWebChatContainerStatefulProps.webChatStyles, ...props.webChatContainerProps?.webChatStyles });
            WebChatStoreLoader.store = null;
            closeChatStateCleanUp(dispatch);
            TelemetryHelper.logActionEvent(LogLevel.INFO, {
                Event: TelemetryEvent.CloseChatCall,
                Description: "Chat was closed succesfully"
            });
        } catch (error) {
            TelemetryHelper.logActionEvent(LogLevel.ERROR, {
                Event: TelemetryEvent.CloseChatMethodException,
                ExceptionDetails: {
                    exception: `Failed to endChat: ${error}`
                }
            });
        } finally {
            dispatch({ type: LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT, payload: 0 });
            dispatch({ type: LiveChatWidgetActionType.SET_POST_CHAT_CONTEXT, payload: undefined });

            // Call direct reset to ensure LazyLoadHandler gets reset regardless of broadcast timing
            LazyLoadHandler.directReset();
            resetActivityMiddlewareCache();
            
            BroadcastService.postMessage({
                eventName: BroadcastEvent.PersistentConversationReset
            });

            closeChatWidget(dispatch, setWebChatStyles, props);
            facadeChatSDK.destroy();
            
            //always post the close chat event after chat closed and cleanup completed
            BroadcastService.postMessage({
                eventName: BroadcastEvent.CloseChat
            });
            TelemetryHelper.logActionEvent(LogLevel.INFO, {
                Event: TelemetryEvent.CloseChatCall,
                Description: "Broadcasted close chat event"
            });
        }
    }
};

export const callingStateCleanUp = (dispatch: Dispatch<ILiveChatWidgetAction>) => {
    dispatch({ type: LiveChatWidgetActionType.SHOW_CALLING_CONTAINER, payload: false });
    dispatch({ type: LiveChatWidgetActionType.SET_INCOMING_CALL, payload: true });
    dispatch({ type: LiveChatWidgetActionType.DISABLE_VIDEO_CALL, payload: true });
    dispatch({ type: LiveChatWidgetActionType.DISABLE_LOCAL_VIDEO, payload: true });
    dispatch({ type: LiveChatWidgetActionType.DISABLE_REMOTE_VIDEO, payload: true });
};

export const endChatStateCleanUp = (dispatch: Dispatch<ILiveChatWidgetAction>) => {
    // Need to clear these states immediately when chat ended from OC.
    dispatch({ type: LiveChatWidgetActionType.SET_RECONNECT_ID, payload: undefined });
    dispatch({ type: LiveChatWidgetActionType.SET_CHAT_DISCONNECT_EVENT_RECEIVED, payload: false });
};

export const closeChatStateCleanUp = (dispatch: Dispatch<ILiveChatWidgetAction>) => {
    dispatch({ type: LiveChatWidgetActionType.SET_CHAT_TOKEN, payload: undefined });
    // dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Closed });
    dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATIONAL_SURVEY_DISPLAY, payload: false });
    dispatch({ type: LiveChatWidgetActionType.SET_RECONNECT_ID, payload: undefined });
    dispatch({ type: LiveChatWidgetActionType.SET_AUDIO_NOTIFICATION, payload: null });
    dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_ENDED_BY, payload: ConversationEndEntity.NotSet });
    dispatch({ type: LiveChatWidgetActionType.SET_CONFIRMATION_STATE, payload: ConfirmationState.NotSet });
    dispatch({ type: LiveChatWidgetActionType.SET_START_CHAT_FAILING, payload: false });
    dispatch({
        type: LiveChatWidgetActionType.SET_PROACTIVE_CHAT_PARAMS, payload: {
            proactiveChatBodyTitle: "",
            proactiveChatEnablePrechat: false,
            proactiveChatInNewWindow: false
        }
    });
    dispatch({ type: LiveChatWidgetActionType.SET_CITATIONS, payload: {} });
    dispatch({ type: LiveChatWidgetActionType.SET_SHOW_EMAIL_TRANSCRIPT_PANE, payload: false });

    // Dismiss the chat disconnect notification banner if it was shown
    NotificationHandler.dismissNotification(NotificationScenarios.ChatDisconnect);

    // Clear live chat context only if chat widget is fully closed to support transcript calls after sessionclose is called
    dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: undefined });
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const logCleanUpDisconnectFailure = (error: any) => {
    TelemetryHelper.logActionEvent(LogLevel.WARN, {
        Event: TelemetryEvent.ChatSDKStateCleanUpDisconnectFailed,
        Description: "Failed to disconnect the previous conversation during chat SDK state clean up.",
        ExceptionDetails: { exception: error?.message ?? error }
    });
};

// Releases the previous session's conversation. Mirrors the cleanup OmnichannelChatSDK.endChat()
// runs in its finally block (disconnect, then drop the reference). Without it, a conversation
// left over from a failed or orphaned start chat, or from a chat ended in another tab (which
// skips the SDK endChat), keeps its messaging session open and leaks into the next chat.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const disconnectConversation = (chatSDK: any) => {
    const conversation = chatSDK.conversation;
    if (!conversation || typeof conversation.disconnect !== "function") {
        return;
    }

    try {
        // ACS conversations disconnect asynchronously; legacy IC3 conversations may not return a promise.
        const result = conversation.disconnect();
        if (result && typeof result.catch === "function") {
            result.catch(logCleanUpDisconnectFailure);
        }
    } catch (error) {
        logCleanUpDisconnectFailure(error);
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const chatSDKStateCleanUp = (chatSDK: any) => {
    if (!chatSDK) {
        return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (chatSDK as any).requestId = uuidv4();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (chatSDK as any).chatToken = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (chatSDK as any).reconnectId = null;
    disconnectConversation(chatSDK);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (chatSDK as any).conversation = null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const endVoiceVideoCallIfOngoing = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>) => {
    let callId = "";
    try {
        if (facadeChatSDK.getChatSDK().isVoiceVideoCallingEnabled()) {
            const voiceVideoCallingSdk = await facadeChatSDK.getVoiceVideoCalling();
            if (voiceVideoCallingSdk && voiceVideoCallingSdk.isInACall()) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                callId = (voiceVideoCallingSdk as any).callId;
                voiceVideoCallingSdk.stopCall();
                TelemetryHelper.logCallingEvent(LogLevel.INFO, {
                    Event: TelemetryEvent.EndCallButtonClick,
                }, callId);
                callingStateCleanUp(dispatch);
            }
        }

    } catch (error) {
        TelemetryHelper.logCallingEvent(LogLevel.ERROR, {
            Event: TelemetryEvent.EndCallButtonClickException,
            ExceptionDetails: {
                exception: `Failed to End Call:  ${error}`
            }
        }, callId);
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const closeChatWidget = (dispatch: Dispatch<ILiveChatWidgetAction>, setWebChatStyles: any, props: ILiveChatWidgetProps) => {
    // Embedded chat
    dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Closed });

    // if customer is setting the hideSendbox, we should not alter its value
    if (props?.webChatContainerProps?.webChatStyles?.hideSendBox === true) return;
    setWebChatStyles((styles: StyleOptions) => ({ ...styles, hideSendBox: false } as StyleOptions));
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const chatTokenCleanUp = async (dispatch: Dispatch<ILiveChatWidgetAction>) => {
    //Just do cleanup here
    dispatch({ type: LiveChatWidgetActionType.SET_CHAT_TOKEN, payload: undefined });

    // Need to keep liveChatContext until chat is fully closed to for transcript download/email
};

const getEndChatEventName = async (facadeChatSDK: FacadeChatSDK, props: ILiveChatWidgetProps) => {
    return getWidgetEndChatEventName(
        facadeChatSDK.getChatSDK()?.omnichannelConfig?.orgId,
        facadeChatSDK.getChatSDK()?.omnichannelConfig?.widgetId,
        props?.controlProps?.widgetInstanceId ?? "");
};

export { prepareEndChat, endChat };
