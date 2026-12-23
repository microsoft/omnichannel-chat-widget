import { BroadcastEvent, ConversationStage, LogLevel, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";
import { Constants, LiveWorkItemState, WidgetLoadTelemetryMessage } from "../../../common/Constants";
import { TelemetryManager, TelemetryTimers } from "../../../common/telemetry/TelemetryManager";
import { cachedChatRestores, readRestoreCache, readStartCache } from "./cachedChatRestore";
import { chatSDKStateCleanUp, closeChatStateCleanUp } from "./endChat";
import { checkContactIdError, createTimer, getConversationDetailsCall, getStateFromCache, getWidgetCacheIdfromProps, isNullOrEmptyString, isNullOrUndefined, isUndefinedOrEmpty } from "../../../common/utils";
import { handleChatReconnect, isPersistentEnabled, isReconnectEnabled } from "./reconnectChatHelper";
import { forceEndChat, handleStartChatError, logStartChatComplete, logWidgetLoadComplete } from "./startChatErrorHandler";

import { ActivityStreamHandler } from "./ActivityStreamHandler";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ConversationState } from "../../../contexts/common/ConversationState";
import { Dispatch } from "react";
import { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import { ILiveChatWidgetAction } from "../../../contexts/common/ILiveChatWidgetAction";
import { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { ILiveChatWidgetProps } from "../interfaces/ILiveChatWidgetProps";
import type LiveChatContext from "@microsoft/omnichannel-chat-sdk/lib/core/LiveChatContext";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import StartChatOptionalParams from "@microsoft/omnichannel-chat-sdk/lib/core/StartChatOptionalParams";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";
import type { StartCache } from "./cachedChatRestore";
import { createAdapter } from "./createAdapter";
import { createOnNewAdapterActivityHandler } from "../../../plugins/newMessageEventHandler";
import { createTrackingForFirstMessage } from "../../../firstresponselatency/FirstMessageTrackerFromBot";
import { flushSync } from "react-dom";
import { isPersistentChatEnabled } from "./liveChatConfigUtils";
import { isMidAuthEnabled } from "./authHelper";
import { setPostChatContextAndLoadSurvey } from "./setPostChatContextAndLoadSurvey";
import { shouldSetPreChatIfPersistentChat } from "./persistentChatHelper";
import { updateTelemetryData } from "./updateSessionDataForTelemetry";

interface IStartChatGuard {
    inFlight: boolean;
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
    // The start guards exclude an in-flight SDK start, but not a cancelled lookup.
    if (cachedChatRestores.get(facadeChatSDK)?.cancelled) {
        cachedChatRestores.delete(facadeChatSDK);
    }

    // reconnect > chat from cache
    if (isReconnectEnabled(props.chatConfig) === true && !isPersistentEnabled(props.chatConfig)) {
        const shouldStartChatNormally = await handleChatReconnect(facadeChatSDK, props, dispatch, setAdapter, initStartChat, state);
        if (!shouldStartChatNormally) {
            return;
        }
    }

    const selection = selectStartCache(props);
    if (!selection || await canConnectToExistingChat(props, facadeChatSDK, state, dispatch, setAdapter, selection)) {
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

    // A different tab can start a chat while the survey request is pending.
    // Select again before publishing Prechat or Loading, and reuse this read for custom context.
    const selection = selectStartCache(props);
    if (!selection || (props && state && await canConnectToExistingChat(props, facadeChatSDK, state, dispatch, setAdapter, selection))) {
        return;
    }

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

    const optionalParams: StartChatOptionalParams = { isProactiveChat };
    
    await initStartChat(facadeChatSDK, dispatch, setAdapter, state, props, optionalParams, undefined, selection);
};

/**
 * Resolves to `true` when the chat reached Active, and `false` when it failed or the call was dropped.
 * It resolves before React renders Active, so callers must use this value rather than reading the conversation state.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const initStartChat = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, state: ILiveChatWidgetContext | undefined, props?: ILiveChatWidgetProps, params?: StartChatOptionalParams, persistedState?: any, selection?: StartCache): Promise<boolean> => {
    const chatStarted = await runExclusively(
        initStartChatGuards,
        facadeChatSDK,
        "Concurrent initStartChat call ignored, a start chat operation is already in progress for this widget instance.",
        () => initStartChatInternal(facadeChatSDK, dispatch, setAdapter, state, props, params, persistedState, selection),
        props);
    return chatStarted === true;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const initStartChatInternal = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, state: ILiveChatWidgetContext | undefined, props?: ILiveChatWidgetProps, params?: StartChatOptionalParams, persistedState?: any, selection?: StartCache): Promise<boolean> => {
    let isStartChatSuccessful = false;
    let adapter: Awaited<ReturnType<typeof createAdapter>>;
    let reconnectDiscarded = false;
    let replacementContext: Partial<LiveChatContext> | undefined;
    let tokenChatId: string | undefined;
    const persistentChatEnabled = isPersistentChatEnabled(state?.domainStates?.liveChatConfig?.LiveWSAndLiveChatEngJoin?.msdyn_conversationmode);

    const cancelRestore = (reason: "busy" | "conflict" | "superseded") => {
        const restore = cachedChatRestores.get(facadeChatSDK);
        if (!restore || restore.cancelled) {
            return !!restore?.cancelled;
        }
        restore.ownershipLoss = reason;
        restore.cancelled = "sdkCleanupPending";
        flushSync(() => {
            closeChatStateCleanUp(dispatch);
            dispatch({ type: LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT, payload: 0 });
            dispatch({ type: LiveChatWidgetActionType.SET_USER_AUTHENTICATED, payload: false });
            dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Closed });
        });
        return true;
    };

    const cancelledAfterFailure = () => {
        const restore = cachedChatRestores.get(facadeChatSDK);
        if (!restore || restore.cancelled || !props) {
            return !!restore?.cancelled;
        }
        // Keep the local error UI for a replacement chat, but never republish a removed chat as a failure.
        if (restore.ownershipLoss === "conflict") {
            return cancelRestore("conflict");
        }
        const { status } = readRestoreCache(props);
        return (status === "reset" || status === "busy") && cancelRestore(status === "busy" ? "busy" : "superseded");
    };

    if (state?.appStates.conversationState === ConversationState.Closed) {
        // Preventive reset to avoid starting chat with previous requestId which could potentially cause problems
        chatSDKStateCleanUp(facadeChatSDK.getChatSDK());
    }

    try {
        if (persistedState?.appStates?.conversationState === ConversationState.Active && params?.liveChatContext) {
            cachedChatRestores.set(facadeChatSDK, { saved: persistedState, fromAnotherTab: true });
            // A synchronous auth reset can otherwise commit before the pending Loading transition.
            flushSync(() => dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Loading }));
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

        const restore = cachedChatRestores.get(facadeChatSDK);
        const needsFinalContext = () => !persistentChatEnabled && (!persistedState || reconnectDiscarded) && isUndefinedOrEmpty(replacementContext);
        const restoreCancelled = (finalRead = false, refreshedReconnectId?: string) => {
            if (!restore || restore.cancelled || !props) {
                return !!restore?.cancelled;
            }
            // A rejected cache write protects the next reload, not this tab's pending SDK start.
            if (restore.ownershipLoss === "conflict") {
                return cancelRestore("conflict");
            }
            const snapshot = readRestoreCache(props);
            if (snapshot.status === "uncoordinated" || snapshot.status === "unavailable") {
                return false;
            }
            // After sign-out the old identifiers only invalidate the discarded chat.
            const saved = restore.discarded ? undefined : restore.saved;
            const selected = replacementContext ?? saved?.domainStates.liveChatContext;
            const chatIds = [selected?.chatToken?.chatId, saved?.domainStates.chatToken?.chatId, tokenChatId];
            const reconnectIds = [saved?.appStates.reconnectId, saved && params?.reconnectId, selected?.reconnectId, refreshedReconnectId];
            const current = snapshot.current;
            const context = current?.domainStates?.liveChatContext;
            const chatId = context?.chatToken?.chatId ?? current?.domainStates?.chatToken?.chatId;
            const reconnectId = current?.appStates?.reconnectId;
            // A shared reconnect ID cannot establish ownership once both chat IDs are known.
            const sharedReconnect = reconnectId && reconnectIds.includes(reconnectId);
            const sameChat = selected?.requestId && context?.requestId
                ? selected.requestId === context.requestId
                : chatId && chatIds.some(Boolean) ? chatIds.includes(chatId) : sharedReconnect;
            const awaitingReplacement = restore.discarded && !replacementContext && !tokenChatId;
            // A rotated ID alone is ambiguous until setup can compare the token or final context.
            const pendingIdentity = !context?.requestId && !chatId && (!reconnectId || !finalRead);
            if (snapshot.status === "current" && (awaitingReplacement || sameChat || pendingIdentity)) {
                return false;
            }
            return cancelRestore(snapshot.status === "busy" ? "busy" : sharedReconnect ? "conflict" : "superseded");
        };

        try {
            // Set custom context params. Returned (not stored module-side) so that concurrent
            // widget instances cannot overwrite each other's custom context.
            const customContextParams = await setCustomContextParams(state, props, selection);
            if (restoreCancelled()) {
                return false;
            }
            const defaultOptionalParams: StartChatOptionalParams = {
                sendDefaultInitContext: true,
                isProactiveChat: !!params?.isProactiveChat,
                portalContactId: window.Microsoft?.Dynamic365?.Portal?.User?.contactId
            };
            const startChatOptionalParams: StartChatOptionalParams = Object.assign({}, params, customContextParams, defaultOptionalParams);

            // MID-AUTH: Add wasAuthenticated flag for reconnect scenarios
            // Tells FacadeChatSDK whether the previous session was authenticated
            // Used to detect auth transitions (Auth->Unauth) and decide whether to call authenticateChat
            const midAuthEnabled = isMidAuthEnabled(state?.domainStates?.liveChatConfig);
            if (midAuthEnabled) {
                const isUserAuthenticated = state?.appStates?.isUserAuthenticated === true ||
                                            persistedState?.appStates?.isUserAuthenticated === true;
                startChatOptionalParams.wasAuthenticated = isUserAuthenticated;
            }

            // startTime is used to determine if a message is history or new, better to be set before creating the adapter to get bandwidth
            const startTime = (new Date().getTime());
            createTrackingForFirstMessage();

            // FacadeChatSDK.startChat() handles:
            // 1. tokenRing() - checks authentication, calls handleAuthentication() if needed
            // 2. Mid-auth: If no token, sets deferInitialAuth=true for unauthenticated flow
            // 3. Mid-auth: On reconnect with valid token, calls authenticateChat to upgrade conversation
            if (startChatOptionalParams.wasAuthenticated && (params?.liveChatContext || params?.reconnectId)) {
                await facadeChatSDK.startChat(startChatOptionalParams, () => {
                    reconnectDiscarded = true;
                    if (restore) {
                        restore.discarded = true;
                        restore.discardedReconnectId = params?.reconnectId;
                    }
                    // Commit the reset before the SDK starts a different chat.
                    flushSync(() => {
                        dispatch({ type: LiveChatWidgetActionType.SET_RECONNECT_ID, payload: undefined });
                        dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: undefined });
                        dispatch({ type: LiveChatWidgetActionType.SET_CHAT_TOKEN, payload: undefined });
                        dispatch({ type: LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT, payload: 0 });
                        dispatch({ type: LiveChatWidgetActionType.SET_USER_AUTHENTICATED, payload: false });
                    });
                });
            } else {
                await facadeChatSDK.startChat(startChatOptionalParams);
            }
            isStartChatSuccessful = true;
            if (restoreCancelled()) {
                return false;
            }
            logStartChatComplete();
            // After sign-out the SDK starts a different chat. Save it before adapter setup can stall.
            if (reconnectDiscarded && !persistentChatEnabled) {
                try {
                    replacementContext = await facadeChatSDK.getCurrentLiveChatContext();
                    if (restoreCancelled()) {
                        return false;
                    }
                    flushSync(() => dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: replacementContext }));
                } catch (error) {
                    if (cancelledAfterFailure()) {
                        return false;
                    }
                    TelemetryHelper.logSDKEvent(LogLevel.WARN, {
                        Event: TelemetryEvent.StartChatMethodException,
                        Description: "Could not read the replacement chat context. Retry after adapter setup.",
                        ExceptionDetails: { exception: error }
                    });
                }
            }
            adapter = await createAdapter(facadeChatSDK, props);
            if (restoreCancelled()) {
                return false;
            }
            setAdapter(adapter);
            const chatToken = await facadeChatSDK.getChatToken();
            tokenChatId = chatToken?.chatId;
            if (restoreCancelled(!needsFinalContext())) {
                return false;
            }
            dispatch({ type: LiveChatWidgetActionType.SET_CHAT_TOKEN, payload: chatToken });
            if (chatToken?.chatId && chatToken?.visitorId) {
                adapter?.activity$?.subscribe(createOnNewAdapterActivityHandler(chatToken.chatId, chatToken.visitorId, startTime));
            }

        } catch (error) {
            if (cancelledAfterFailure()) {
                return false;
            }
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
        }

        if (persistedState && !reconnectDiscarded) {
            const restoredState = cachedChatRestores.get(facadeChatSDK)?.saved ?? persistedState;
            dispatch({ type: LiveChatWidgetActionType.SET_WIDGET_STATE, payload: restoredState });
            logWidgetLoadComplete(WidgetLoadTelemetryMessage.PersistedStateRetrievedMessage);
            // Set post chat context in state, load in background to do not block the load
            setPostChatContextAndLoadSurvey(facadeChatSDK, dispatch, true);
            return true;
        }

        // Persistent Chat relies on the `reconnectId` retrieved from reconnectablechats API to reconnect upon start chat and not `liveChatContext`
        if (needsFinalContext()) {
            const liveChatContext: Partial<LiveChatContext> = await facadeChatSDK.getCurrentLiveChatContext();
            if (reconnectDiscarded) {
                replacementContext = liveChatContext;
            }
            if (restoreCancelled(true, liveChatContext?.reconnectId)) {
                return false;
            }
            dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: liveChatContext });
        }

        logWidgetLoadComplete();
        // Set post chat context in state, load in background to do not block the load
        setPostChatContextAndLoadSurvey(facadeChatSDK, dispatch);
        // Updating chat session detail for telemetry, in background: getConversationDetails retries until the
        // live work item exists (several seconds), and awaiting it would hold the start chat locks and drop the next start chat
        updateTelemetryData(facadeChatSDK, dispatch);
        return true;
    } catch (ex) {
        if (!cachedChatRestores.get(facadeChatSDK)?.cancelled && !(isStartChatSuccessful && cancelledAfterFailure())) {
            handleStartChatError(dispatch, facadeChatSDK, props, ex, isStartChatSuccessful);
        }
        return false;
    } finally {
        const cancelled = cachedChatRestores.get(facadeChatSDK)?.cancelled;
        if (cancelled && adapter) {
            try {
                adapter.end?.();
            } catch (error) {
                TelemetryHelper.logWebChatEvent(LogLevel.ERROR, {
                    Event: TelemetryEvent.EndingAdapterAfterDisconnectionError,
                    ExceptionDetails: { exception: error }
                });
            }
            setAdapter(undefined);
        }
        if (cancelled === "sdkCleanupPending" && isStartChatSuccessful) {
            // Disconnect a shared reconnect locally. Only sign-out started a new server chat.
            await forceEndChat(facadeChatSDK, !reconnectDiscarded);
        }
        if (persistedState) {
            cachedChatRestores.delete(facadeChatSDK);
        }
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const canConnectToExistingChat = async (props: ILiveChatWidgetProps, facadeChatSDK: FacadeChatSDK, state: ILiveChatWidgetContext, dispatch: Dispatch<ILiveChatWidgetAction>, setAdapter: any, selection: StartCache) => {
    // By pass this function in case of popout chat
    if (state?.appStates?.hideStartChatButton === true) {
        return false;
    }

    const persistedState = selection.state;

    //Connect to only active chat session
    if (persistedState &&
        !isUndefinedOrEmpty(persistedState?.domainStates?.liveChatContext) &&
        persistedState?.appStates?.conversationState === ConversationState.Active) {
        const optionalParams = { liveChatContext: persistedState?.domainStates?.liveChatContext };
        await initStartChat(facadeChatSDK, dispatch, setAdapter, state, props, optionalParams, persistedState, selection);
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
const setCustomContextParams = async (state: ILiveChatWidgetContext | undefined, props?: ILiveChatWidgetProps, selection?: StartCache): Promise<StartChatOptionalParams> => {

    if (state?.domainStates?.customContext) {
        return {
            customContext: JSON.parse(JSON.stringify(state?.domainStates?.customContext))
        };
    }

    const widgetInstanceId = props ? getWidgetCacheIdfromProps(props) : "";
    // Add custom context only for unauthenticated chat
    const persistedState = selection?.key === widgetInstanceId ? selection.state : getStateFromCache(widgetInstanceId);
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

export const selectStartCache = (props?: ILiveChatWidgetProps): StartCache | undefined => {
    if (props && props.allowSdkChatSupport !== false && !props.controlProps?.hideStartChatButton) {
        const popoutKey = getWidgetCacheIdfromProps(props, true);
        if (!isNullOrEmptyString(popoutKey)) {
            const popout = readStartCache(popoutKey);
            if (!popout) {
                return;
            }
            if (popout.state?.appStates?.conversationState === ConversationState.Active &&
                !isUndefinedOrEmpty(popout.state.domainStates?.liveChatContext)) {
                BroadcastService.postMessage({ eventName: BroadcastEvent.InitiateStartChatInPopoutMode });
                return;
            }
        }
    }
    const key = props ? getWidgetCacheIdfromProps(props) : "";
    return props?.contextDataStore ? readStartCache(key, props.contextDataStore, "required") : readStartCache(key);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const checkIfConversationStillValid = async (facadeChatSDK: FacadeChatSDK, dispatch: Dispatch<ILiveChatWidgetAction>, state: ILiveChatWidgetContext, onInvalid: () => void): Promise<boolean> => {
    const restore = cachedChatRestores.get(facadeChatSDK);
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
        if (restore?.cancelled) {
            return false;
        }

        const ended = conversationDetails?.state === LiveWorkItemState.Closed || conversationDetails?.state === LiveWorkItemState.WrapUp;
        if (Object.keys(conversationDetails).length === 0 || isNullOrUndefined(conversationDetails.state) || ended) {
            // Commit cleanup while the restore writer still owns the cache.
            flushSync(() => {
                if (ended) {
                    onInvalid();
                    dispatch({ type: LiveChatWidgetActionType.SET_RECONNECT_ID, payload: undefined });
                    dispatch({ type: LiveChatWidgetActionType.SET_CHAT_TOKEN, payload: undefined });
                }
                dispatch({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: undefined });
                dispatch({ type: LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT, payload: 0 });
            });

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