import { BroadcastEvent, ConversationStage, LogLevel, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";
import { ChatSDKError, ChatSDKErrorName } from "@microsoft/omnichannel-chat-sdk";
import { Constants, ConversationEndEntity, LiveWorkItemState, WidgetLoadTelemetryMessage } from "../../../common/Constants";
import { TelemetryManager, TelemetryTimers } from "../../../common/telemetry/TelemetryManager";
import { checkContactIdError, createTimer, getConversationDetailsCall, getStateFromCache, getWidgetCacheIdfromProps, isNullOrEmptyString, isNullOrUndefined, isUndefinedOrEmpty } from "../../../common/utils";
import { handleChatReconnect, isPersistentEnabled, isReconnectEnabled } from "./reconnectChatHelper";
import { handleStartChatError, logStartChatComplete, logWidgetLoadComplete } from "./startChatErrorHandler";
import { isCachedChatRestorable, preserveLookupRetry } from "./isCachedChatRestorable";

import { ActivityStreamHandler } from "./ActivityStreamHandler";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ConversationState } from "../../../contexts/common/ConversationState";
import { Dispatch } from "react";
import { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import type IChatToken from "@microsoft/omnichannel-chat-sdk/lib/external/IC3Adapter/IChatToken";
import { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { ILiveChatWidgetProps } from "../interfaces/ILiveChatWidgetProps";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { StartChatFailureType } from "../../../contexts/common/StartChatFailureType";
import StartChatOptionalParams from "@microsoft/omnichannel-chat-sdk/lib/core/StartChatOptionalParams";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";
import { chatSDKStateCleanUp } from "./endChat";
import { createAdapter } from "./createAdapter";
import { createOnNewAdapterActivityHandler } from "../../../plugins/newMessageEventHandler";
import { createTrackingForFirstMessage } from "../../../firstresponselatency/FirstMessageTrackerFromBot";
import { isPersistentChatEnabled } from "./liveChatConfigUtils";
import { isMidAuthEnabled } from "./authHelper";
import { setPostChatContextAndLoadSurvey } from "./setPostChatContextAndLoadSurvey";
import { shouldSetPreChatIfPersistentChat } from "./persistentChatHelper";
import { updateTelemetryData } from "./updateSessionDataForTelemetry";

interface IRestoreAuth {
    requestId: string;
    sessionId?: string | null;
    authenticated?: boolean;
}

interface IStartChatGuard {
    inFlight: boolean;
    restoreAuth?: IRestoreAuth;
}

/**
 * Per widget instance mutexes for the two chat creation entry points.
 *
 * Every guard in the prepareStartChat -> setPreChatAndInitiateChat -> initStartChat chain
 * checks `conversationState === Closed`, but React state is updated asynchronously. A second
 * invocation fired within the same render cycle (for example a rapid double click on the chat
 * button, or a chat button click racing a BroadcastEvent.StartChat) therefore still observes
 * the stale `Closed` state, reaches `facadeChatSDK.startChat()` and creates a second
 * conversation on the backend which is then orphaned and never ended.
 *
 * The locks are keyed by FacadeChatSDK instance rather than being module wide, because a host
 * page can mount several independent widgets, each with its own widgetInstanceId and its own
 * FacadeChatSDK (created once per widget in LiveChatWidget.tsx). A module wide lock would make
 * widget A's start chat silently drop widget B's legitimate simultaneous start chat.
 *
 * The two maps are separate because prepareStartChat calls initStartChat; sharing a single lock
 * would make the nested call see its own parent as in flight and drop it. prepareStartChat is
 * additionally blocked by an in flight initStartChat (pre-chat submit, reconnect, or the
 * hideStartChatButton bootstrap call initStartChat directly). Otherwise a later prepareStartChat
 * would dispatch Loading and maximize the widget, and only then have its nested initStartChat
 * dropped.
 */
const prepareStartChatGuards = new WeakMap<object, IStartChatGuard>();
const initStartChatGuards = new WeakMap<object, IStartChatGuard>();

const isOngoingChat = ({ conversationEndedBy, chatDisconnectEventReceived }: ILiveChatWidgetContext["appStates"]) =>
    !chatDisconnectEventReceived && (!conversationEndedBy || conversationEndedBy === ConversationEndEntity.NotSet);

const restoredAuthentication = (facade: FacadeChatSDK, saved: ILiveChatWidgetContext, restore: IRestoreAuth, chatToken: IChatToken) => {
    const sdk = facade.getChatSDK();
    const context = saved.domainStates.liveChatContext;
    const sameChat = !!restore.requestId && sdk.requestId === restore.requestId && context?.requestId === restore.requestId &&
        (!context.sessionId || context.sessionId === sdk.sessionId) &&
        (!chatToken?.requestId || chatToken.requestId === restore.requestId) &&
        (!context.chatToken?.chatId || context.chatToken.chatId === chatToken?.chatId) &&
        restore.sessionId === sdk.sessionId && isOngoingChat(saved.appStates);
    return sameChat && (restore.authenticated ?? saved.appStates.isUserAuthenticated);
};

// The broadcast can arrive before the adapter is ready. Only a delivered event for
// this restore can override the snapshot, never a flag left in the local widget.
export const applyAuthTransition = (facade: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, requestId: string | undefined, authenticated: boolean) => {
    const restore = initStartChatGuards.get(facade)?.restoreAuth;
    if (restore) {
        if (!requestId || requestId !== restore.requestId) {
            return;
        }
        // During token lookup the SDK still has the previous request ID. Retain the
        // event for replay, but do not apply it to that previous session.
        restore.authenticated = authenticated;
    }
    if (requestId && requestId !== facade.getChatSDK().requestId) {
        return;
    }
    dispatch({ type: LiveChatWidgetActionType.SET_USER_AUTHENTICATED, payload: authenticated });
};

// Fallback owner used only when no FacadeChatSDK instance is available to key on, so the guard
// degrades to the module wide behaviour instead of disappearing altogether.
const unkeyedGuardOwner = {};

const getGuard = (guards: WeakMap<object, IStartChatGuard>, facadeChatSDK?: FacadeChatSDK): IStartChatGuard => {
    const owner: object = facadeChatSDK ?? unkeyedGuardOwner;
    let guard = guards.get(owner);

    if (!guard) {
        guard = { inFlight: false };
        guards.set(owner, guard);
    }

    return guard;
};

/**
 * Runs `operation` only if no other invocation for the same widget instance is already in
 * flight. Concurrent invocations are dropped (and reported through telemetry) rather than
 * awaiting the in-flight promise, so a future re-entrant call can never deadlock on itself.
 * A dropped invocation resolves to `undefined`.
 *
 * `blockedBy` lets an operation also yield to a different, already running operation for the
 * same widget instance without claiming that operation's lock.
 */
const runExclusively = async <T>(guards: WeakMap<object, IStartChatGuard>, facadeChatSDK: FacadeChatSDK, description: string, operation: () => Promise<T>, props?: ILiveChatWidgetProps, blockedBy?: WeakMap<object, IStartChatGuard>): Promise<T | undefined> => {
    const guard = getGuard(guards, facadeChatSDK);
    const blockingGuard = blockedBy ? getGuard(blockedBy, facadeChatSDK) : undefined;

    if (guard.inFlight || blockingGuard?.inFlight) {
        TelemetryHelper.logActionEvent(LogLevel.WARN, {
            Event: TelemetryEvent.ConcurrentStartChatRejected,
            Description: description,
            CustomProperties: { WidgetCacheId: props ? getWidgetCacheIdfromProps(props) : undefined }
        });
        return undefined;
    }

    // Claim the lock before invoking the operation, so a re-entrant call made from the
    // operation's synchronous preamble (before its first await) cannot slip past the check above.
    guard.inFlight = true;

    try {
        return await operation();
    } finally {
        guard.inFlight = false;
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prepareStartChat = async (props: ILiveChatWidgetProps, facadeChatSDK: FacadeChatSDK, state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any): Promise<void> => {
    return runExclusively(
        prepareStartChatGuards,
        facadeChatSDK,
        "Concurrent prepareStartChat call ignored, a start chat operation is already in progress for this widget instance.",
        () => prepareStartChatInternal(props, facadeChatSDK, state, dispatch, setAdapter),
        props,
        initStartChatGuards);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prepareStartChatInternal = async (props: ILiveChatWidgetProps, facadeChatSDK: FacadeChatSDK, state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any) => {
    // reconnect > chat from cache
    if (isReconnectEnabled(props.chatConfig) === true && !isPersistentEnabled(props.chatConfig)) {
        const shouldStartChatNormally = await handleChatReconnect(facadeChatSDK, props, dispatch, setAdapter, initStartChat, state);
        if (!shouldStartChatNormally) {
            return;
        }
    }

    // Check if there is any active popout chats in cache
    if (await canStartPopoutChat(props)) {
        return;
    }

    // Can connect to existing chat session
    if (await canConnectToExistingChat(props, facadeChatSDK, state, dispatch, setAdapter)) {
        return;
    }

    // Setting Proactive chat settings
    const isProactiveChat = state.appStates.conversationState === ConversationState.ProactiveChat;
    const isPreChatEnabledInProactiveChat = state.appStates.proactiveChatStates.proactiveChatEnablePrechat;

    //Setting PreChat and intiate chat
    await setPreChatAndInitiateChat(facadeChatSDK, dispatch, setAdapter, isProactiveChat, isPreChatEnabledInProactiveChat, state, props);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const setPreChatAndInitiateChat = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, isProactiveChat?: boolean | false, proactiveChatEnablePrechatState?: boolean | false, state?: ILiveChatWidgetContext, props?: ILiveChatWidgetProps) => {
    const params = await prepareNewChat(facadeChatSDK, dispatch, isProactiveChat, proactiveChatEnablePrechatState, state, props);
    if (params) {
        return initStartChat(facadeChatSDK, dispatch, setAdapter, state, props, params);
    }
};

const prepareNewChat = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, isProactiveChat?: boolean, proactiveChatEnablePrechatState?: boolean, state?: ILiveChatWidgetContext, props?: ILiveChatWidgetProps): Promise<StartChatOptionalParams | undefined> => {
    // Reset before loading prechat to avoid starting chat with previous requestId
    if (state?.appStates.conversationState === ConversationState.Closed) {
        // Preventive reset to avoid starting chat with previous requestId which could potentially cause problems
        chatSDKStateCleanUp(facadeChatSDK.getChatSDK());
    }

    // Getting prechat Survey Context
    const parseToJson = false;
    const preChatSurveyResponse: string = props?.preChatSurveyPaneProps?.controlProps?.payload ?? await facadeChatSDK.getPreChatSurvey(parseToJson);
    let showPrechat = isProactiveChat ? preChatSurveyResponse && proactiveChatEnablePrechatState : (preChatSurveyResponse && !props?.controlProps?.hidePreChatSurveyPane);
    showPrechat = await shouldSetPreChatIfPersistentChat(facadeChatSDK, state?.domainStates?.liveChatConfig?.LiveWSAndLiveChatEngJoin?.msdyn_conversationmode, showPrechat as boolean);

    if (showPrechat) {
        const isOutOfOperatingHours = state?.domainStates?.liveChatConfig?.LiveWSAndLiveChatEngJoin?.OutOfOperatingHours?.toString().toLowerCase() === "true";
        if (isOutOfOperatingHours) {
            state?.appStates.isMinimized && dispatch({ type: LiveChatWidgetActionType.SET_MINIMIZED, payload: false });
            dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.OutOfOffice });
            return;
        } else {
            TelemetryHelper.logLoadingEvent(LogLevel.INFO, { Event: TelemetryEvent.PrechatSurveyExpected });

            dispatch({ type: LiveChatWidgetActionType.SET_PRE_CHAT_SURVEY_RESPONSE, payload: preChatSurveyResponse });
            dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Prechat });
            
            // If minimized, maximize the chat, if the state is missing, consider it as minimized
            if (state?.appStates.isMinimized === undefined || state?.appStates?.isMinimized === true) {
                dispatch({ type: LiveChatWidgetActionType.SET_MINIMIZED, payload: false });

                // this event will notify the upper layer to maximize the widget, an event missing during multi-tab scenario.
                BroadcastService.postMessage({
                    eventName: BroadcastEvent.MaximizeChat,
                    payload: {
                        height: state?.domainStates?.widgetSize?.height,
                        width: state?.domainStates?.widgetSize?.width,
                        runtimeId : TelemetryManager?.InternalTelemetryData?.lcwRuntimeId
                    }
                });
            }
            return;
        }
    }

    //Initiate start chat
    dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Loading });

    /**
     * Send max event, since there is a path coming from hide button + LCW SDK that intialize the components
     * but dont maximize it.
     * 
     * This is because a new change to control OOH as closed event when a widget is coming from chat.
     */
    if (state?.appStates.isMinimized === undefined || state?.appStates?.isMinimized === true) {
        dispatch({ type: LiveChatWidgetActionType.SET_MINIMIZED, payload: false });
        // this event will notify the upper layer to maximize the widget, an event missing during multi-tab scenario.
        BroadcastService.postMessage({
            eventName: BroadcastEvent.MaximizeChat,
            payload: {
                height: state?.domainStates?.widgetSize?.height,
                width: state?.domainStates?.widgetSize?.width,
                runtimeId : TelemetryManager?.InternalTelemetryData?.lcwRuntimeId
            }
        });
    }

    return { isProactiveChat };
};

/**
 * Resolves to `true` when the chat reached Active, and `false` when it failed or the call was dropped.
 * It resolves before React renders Active, so callers must use this value rather than reading the conversation state.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const initStartChat = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, state: ILiveChatWidgetContext | undefined, props?: ILiveChatWidgetProps, params?: StartChatOptionalParams, persistedState?: ILiveChatWidgetContext): Promise<boolean> => {
    const result = await runExclusively(
        initStartChatGuards,
        facadeChatSDK,
        "Concurrent initStartChat call ignored, a start chat operation is already in progress for this widget instance.",
        async () => {
            const outcome = await initStartChatInternal(facadeChatSDK, dispatch, setAdapter, state, props, params, persistedState);
            if (outcome !== ConversationState.Closed || !params?.liveChatContext || !state?.appStates.hideStartChatButton) {
                return outcome;
            }

            // Keep the same guard through the survey lookup and fresh start. A hidden launcher
            // has no button to restart the expired chat, and a broadcast can arrive while Closed.
            const freshParams = await prepareNewChat(facadeChatSDK, dispatch, false, false, state, props);
            if (freshParams) {
                // React has not necessarily rendered the cleanup and Loading actions yet.
                const freshState = {
                    ...state,
                    appStates: {
                        ...state.appStates,
                        conversationState: ConversationState.Loading,
                        isUserAuthenticated: false,
                        isMinimized: false,
                        chatDisconnectEventReceived: false
                    },
                    domainStates: {
                        ...state.domainStates,
                        liveChatContext: undefined,
                        chatToken: undefined,
                        startChatFailureType: StartChatFailureType.Generic
                    }
                };
                return initStartChatInternal(facadeChatSDK, dispatch, setAdapter, freshState, props, freshParams);
            }
        },
        props);
    return result === ConversationState.Active;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const initStartChatInternal = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, state: ILiveChatWidgetContext | undefined, props?: ILiveChatWidgetProps, params?: StartChatOptionalParams, persistedState?: ILiveChatWidgetContext): Promise<ConversationState | undefined> => {
    let isStartChatSuccessful = false;
    const guard = getGuard(initStartChatGuards, facadeChatSDK);
    const persistentChatEnabled = isPersistentChatEnabled(state?.domainStates?.liveChatConfig?.LiveWSAndLiveChatEngJoin?.msdyn_conversationmode);
    const retryingLookup = !!params?.liveChatContext &&
        (persistedState ?? state)?.domainStates?.startChatFailureType === StartChatFailureType.ConversationDetailsRetrievalFailure;

    if (state?.appStates.conversationState === ConversationState.Closed) {
        // Preventive reset to avoid starting chat with previous requestId which could potentially cause problems
        chatSDKStateCleanUp(facadeChatSDK.getChatSDK());
    }

    try {
        const midAuthEnabled = isMidAuthEnabled(state?.domainStates?.liveChatConfig);
        if (persistedState && params?.liveChatContext) {
            if (midAuthEnabled) {
                guard.restoreAuth = { requestId: params.liveChatContext.requestId };
            }
            // Seed once, before a broadcast can supersede the saved flag. Never replay it on failure.
            dispatch({
                type: LiveChatWidgetActionType.SET_USER_AUTHENTICATED,
                payload: isOngoingChat(persistedState.appStates) && persistedState.appStates.isUserAuthenticated === true
            });
        }
        if (retryingLookup && persistedState) {
            preserveLookupRetry(dispatch, persistedState);
        } else if (!retryingLookup && state?.domainStates?.startChatFailureType === StartChatFailureType.ConversationDetailsRetrievalFailure) {
            dispatch({ type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE, payload: StartChatFailureType.Generic });
        }
        // Clear disconnect state on start chat
        state?.appStates?.chatDisconnectEventReceived && dispatch({ type: LiveChatWidgetActionType.SET_CHAT_DISCONNECT_EVENT_RECEIVED, payload: false });

        //Start widget load timer
        TelemetryTimers.WidgetLoadTimer = createTimer();

        TelemetryHelper.logLoadingEventToAllTelemetry(LogLevel.INFO, {
            Event: TelemetryEvent.WidgetLoadStarted,
            Description: "Widget start chat started.",
            CustomProperties: { ConversationStage: ConversationStage.Initialization }
        });

        //Check if chat retrieved from cache
        if (persistedState || params?.liveChatContext) {
            BroadcastService.postMessage({
                eventName: BroadcastEvent.ChatRetrievedFromCache,
                payload: {
                    chatId: persistedState?.domainStates?.liveChatContext?.chatToken?.chatId,
                    requestId: persistedState?.domainStates?.liveChatContext?.requestId
                }
            });
        }

        let chatToken: IChatToken;
        try {
            // Set custom context params. Returned (not stored module-side) so that concurrent
            // widget instances cannot overwrite each other's custom context.
            const customContextParams = await setCustomContextParams(state, props);
            const defaultOptionalParams: StartChatOptionalParams = {
                sendDefaultInitContext: true,
                isProactiveChat: !!params?.isProactiveChat,
                portalContactId: window.Microsoft?.Dynamic365?.Portal?.User?.contactId
            };
            const startChatOptionalParams: StartChatOptionalParams = Object.assign({}, params, customContextParams, defaultOptionalParams);

            // MID-AUTH: Add wasAuthenticated flag for reconnect scenarios
            // Tells FacadeChatSDK whether the previous session was authenticated
            // Used to detect auth transitions (Auth->Unauth) and decide whether to call authenticateChat
            if (midAuthEnabled) {
                startChatOptionalParams.wasAuthenticated = (persistedState ?? state)?.appStates?.isUserAuthenticated === true;
            }

            // startTime is used to determine if a message is history or new, better to be set before creating the adapter to get bandwidth
            const startTime = (new Date().getTime());
            createTrackingForFirstMessage();

            // FacadeChatSDK.startChat() handles:
            // 1. tokenRing() - checks authentication, calls handleAuthentication() if needed
            // 2. Mid-auth: If no token, sets deferInitialAuth=true for unauthenticated flow
            // 3. Mid-auth: On reconnect with valid token, calls authenticateChat to upgrade conversation
            await facadeChatSDK.startChat(startChatOptionalParams);
            if (guard.restoreAuth && startChatOptionalParams.liveChatContext) {
                guard.restoreAuth.sessionId = facadeChatSDK.getChatSDK().sessionId;
            } else if (guard.restoreAuth) {
                // On sign-out the facade discards the reconnect parameters and starts a new chat.
                guard.restoreAuth = undefined;
                persistedState = undefined;
                dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: undefined });
                dispatch({ type: LiveChatWidgetActionType.SET_USER_AUTHENTICATED, payload: false });
            }
            logStartChatComplete();
            isStartChatSuccessful = true;
            chatToken = await createAdapterAndSubscribe(facadeChatSDK, dispatch, setAdapter, startTime, props);

        } catch (error) {
            checkContactIdError(error);
            TelemetryHelper.logSDKEvent(LogLevel.ERROR, {
                Event: TelemetryEvent.StartChatMethodException,
                ExceptionDetails: {
                    exception: `Failed to setup startChat: ${error}`
                }
            });
            BroadcastService.postMessage({
                eventName: BroadcastEvent.OnWidgetError,
                payload: {
                    errorMessage: error,
                }
            });

            isStartChatSuccessful = false;
            throw error;
        }


        // Set app state to Active
        if (isStartChatSuccessful) {
            ActivityStreamHandler.uncork();
            // Update start chat failure app state if chat loads successfully
            dispatch({ type: LiveChatWidgetActionType.SET_START_CHAT_FAILING, payload: false });
            dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Active });
            if (retryingLookup && !persistedState) {
                dispatch({ type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE, payload: StartChatFailureType.Generic });
            }
        }

        if (persistedState) {
            // A failed restore in another tab can save the context without a top-level chat token.
            let restoredState = retryingLookup ? {
                ...persistedState,
                appStates: { ...persistedState.appStates, conversationState: ConversationState.Active, startChatFailed: false },
                domainStates: { ...persistedState.domainStates, chatToken, startChatFailureType: StartChatFailureType.Generic }
            } : persistedState;
            const restore = guard.restoreAuth;
            if (restore) {
                const isUserAuthenticated = restoredAuthentication(facadeChatSDK, persistedState, restore, chatToken);
                restoredState = { ...restoredState, appStates: { ...restoredState.appStates, isUserAuthenticated } };
            }
            dispatch({ type: LiveChatWidgetActionType.SET_WIDGET_STATE, payload: restoredState });
            logWidgetLoadComplete(WidgetLoadTelemetryMessage.PersistedStateRetrievedMessage);
            // Set post chat context in state, load in background to do not block the load
            setPostChatContextAndLoadSurvey(facadeChatSDK, dispatch, true);
            return ConversationState.Active;
        }

        // Persistent Chat relies on the `reconnectId` retrieved from reconnectablechats API to reconnect upon start chat and not `liveChatContext`
        if (!persistentChatEnabled) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const liveChatContext: any = await facadeChatSDK?.getCurrentLiveChatContext();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: liveChatContext });
        }

        logWidgetLoadComplete();
        // Set post chat context in state, load in background to do not block the load
        setPostChatContextAndLoadSurvey(facadeChatSDK, dispatch);
        // Updating chat session detail for telemetry, in background: getConversationDetails retries until the
        // live work item exists (several seconds), and awaiting it would hold the start chat locks and drop the next start chat
        updateTelemetryData(facadeChatSDK, dispatch);
        return ConversationState.Active;
    } catch (ex) {
        const restore = guard.restoreAuth;
        if (restore && persistedState && restore.authenticated !== undefined &&
            ex instanceof ChatSDKError && ex.message === ChatSDKErrorName.ConversationDetailsRetrievalFailure) {
            // The SDK adopts the saved request and token before the lookup, even when the lookup fails.
            const sdk = facadeChatSDK.getChatSDK();
            if (restore.sessionId === undefined) {
                restore.sessionId = sdk.sessionId;
            }
            const token = await sdk.getChatToken(true).catch(() => {
                TelemetryHelper.logSDKEvent(LogLevel.WARN, {
                    Event: TelemetryEvent.StartChatMethodException,
                    Description: "Cannot verify the saved chat after the lookup failed. The cached chat token is unavailable."
                });
            });
            dispatch({
                type: LiveChatWidgetActionType.SET_USER_AUTHENTICATED,
                payload: !!token && restoredAuthentication(facadeChatSDK, persistedState, restore, token)
            });
        }
        return handleStartChatError(dispatch, facadeChatSDK, props, ex, isStartChatSuccessful, persistedState, retryingLookup);
    } finally {
        guard.restoreAuth = undefined;
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const createAdapterAndSubscribe = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, startTime: number,  props?: ILiveChatWidgetProps) => {
    // New adapter creation
    const newAdapter = await createAdapter(facadeChatSDK, props);
    setAdapter(newAdapter);

    const chatToken = await facadeChatSDK?.getChatToken();
    dispatch({ type: LiveChatWidgetActionType.SET_CHAT_TOKEN, payload: chatToken });
    if (chatToken?.chatId && chatToken?.visitorId) {
        newAdapter?.activity$?.subscribe(createOnNewAdapterActivityHandler(chatToken.chatId, chatToken.visitorId, startTime));
    }
    return chatToken;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const canConnectToExistingChat = async (props: ILiveChatWidgetProps, facadeChatSDK: FacadeChatSDK, state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any) => {
    // By pass this function in case of popout chat
    if (state?.appStates?.hideStartChatButton === true) {
        return false;
    }

    const persistedState = getStateFromCache(getWidgetCacheIdfromProps(props));

    //Connect to only active chat session, or to one whose restore failed on the conversation details lookup
    if (persistedState && isCachedChatRestorable(persistedState)) {
        dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Loading });
        const optionalParams = { liveChatContext: persistedState?.domainStates?.liveChatContext };
        await initStartChat(facadeChatSDK, dispatch, setAdapter, state, props, optionalParams, persistedState);
        return true;
    }
    return false;
};

/**
 * Resolves the custom context to start the chat with.
 *
 * Returns the resolved params instead of mutating module-level state: a page can host several
 * independent widgets, and once per-instance start-chat guards allow them to run concurrently,
 * shared mutable state would let one widget overwrite another widget's custom context.
 */
const setCustomContextParams = async (state: ILiveChatWidgetContext | undefined, props?: ILiveChatWidgetProps): Promise<StartChatOptionalParams> => {

    if (state?.domainStates?.customContext) {
        return {
            customContext: JSON.parse(JSON.stringify(state?.domainStates?.customContext))
        };
    }

    const widgetInstanceId = props ? getWidgetCacheIdfromProps(props) : "";
    // Add custom context only for unauthenticated chat
    const persistedState = getStateFromCache(widgetInstanceId);
    const customContextLocal = persistedState?.domainStates?.customContext ?? props?.initialCustomContext;
    if (customContextLocal) {
        TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
            Event: TelemetryEvent.SettingCustomContext,
            Description: "Setting custom context for unauthenticated chat"
        });

        return {
            customContext: JSON.parse(JSON.stringify(customContextLocal))
        };
    }

    const customContextFromParent = await getInitContextParamsForPopout();
    if (!isUndefinedOrEmpty(customContextFromParent?.contextVariables)) {
        return {
            customContext: JSON.parse(JSON.stringify(customContextFromParent.contextVariables))
        };
    }

    return {};
};

const canStartPopoutChat = async (props: ILiveChatWidgetProps) => {
    if (props.allowSdkChatSupport === false) {
        return false;
    }

    const popoutWidgetInstanceId = getWidgetCacheIdfromProps(props, true);

    if (!isNullOrEmptyString(popoutWidgetInstanceId)) {
        const persistedState = getStateFromCache(popoutWidgetInstanceId);

        if (persistedState && isCachedChatRestorable(persistedState)) {
            // Initiate popout chat
            BroadcastService.postMessage({
                eventName: BroadcastEvent.InitiateStartChatInPopoutMode
            });
            return true;
        }
    }
    return false;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const checkIfConversationStillValid = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, state: ILiveChatWidgetContext): Promise<boolean> => {
    const requestIdFromCache = state.domainStates?.liveChatContext?.requestId;
    const liveChatContext = state?.domainStates?.liveChatContext;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let conversationDetails: any = undefined;
    // Preserve current requestId
    const currentRequestId = facadeChatSDK.getChatSDK().requestId ?? "";
    dispatch({ type: LiveChatWidgetActionType.SET_INITIAL_CHAT_SDK_REQUEST_ID, payload: currentRequestId });

    try {
        facadeChatSDK.getChatSDK().requestId = requestIdFromCache;
        conversationDetails = await getConversationDetailsCall(facadeChatSDK, liveChatContext);

        // An empty or failed lookup does not prove that the saved conversation is invalid.
        // Keep the saved context and let SDK startChat decide (404 -> InvalidConversation, other failures -> ConversationDetailsRetrievalFailure).
        if (!isUndefinedOrEmpty(liveChatContext) && isNullOrUndefined(conversationDetails?.state)) {
            TelemetryHelper.logActionEvent(LogLevel.WARN, {
                Event: TelemetryEvent.GetConversationDetailsException,
                Description: "Conversation details are unknown. Saved chat context kept for restore."
            });
            return true;
        }

        if (Object.keys(conversationDetails).length === 0 || isNullOrUndefined(conversationDetails.state) || conversationDetails.state === LiveWorkItemState.Closed || conversationDetails.state === LiveWorkItemState.WrapUp) {           
            dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: undefined });
            dispatch({ type: LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT, payload: 0 });

            if (currentRequestId) {
                facadeChatSDK.getChatSDK().requestId = currentRequestId;
            }
            return false;
        }
        return true;
    }
    catch (error) {
        TelemetryHelper.logActionEvent(LogLevel.ERROR, {
            Event: TelemetryEvent.GetConversationDetailsException,
            ExceptionDetails: {
                exception: `Conversation is not valid: ${error}`
            }
        });
        return false;
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getInitContextParamsForPopout = async (): Promise<any> => {
    return window.opener ? await getInitContextParamForPopoutFromOuterScope(window.opener) : null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getInitContextParamForPopoutFromOuterScope = async (scope: any): Promise<any> =>  {
    let payload;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let waitPromiseResolve: any;
    const waitPromise = new Promise((res, rej) => {
        waitPromiseResolve = res;
        setTimeout(() => rej("Failed to find method in outer scope"), 5000);
    }).catch((rej) => console.warn(rej));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const getInitContextParamsFromParent = (e: any) => {
        if (e.data && e.data.messageName == Constants.InitContextParamsResponse) {
            payload = e.data.payload;
            waitPromiseResolve();
        }
    };

    window.addEventListener("message", getInitContextParamsFromParent, false);
    scope.postMessage({ messageName: Constants.InitContextParamsRequest }, "*");
    await waitPromise;
    window.removeEventListener("message", getInitContextParamsFromParent, false);
    return payload;
};
export { prepareStartChat, initStartChat, setPreChatAndInitiateChat, checkIfConversationStillValid };