import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Subject } from "rxjs";
import { takeUntil } from "rxjs/operators";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ChatSDKError, ChatSDKErrorName, OmnichannelChatSDK } from "@microsoft/omnichannel-chat-sdk";
import LiveChatVersion from "@microsoft/omnichannel-chat-sdk/lib/core/LiveChatVersion";
import type OmnichannelMessage from "@microsoft/omnichannel-chat-sdk/lib/core/messaging/OmnichannelMessage";
import { ResourceType, Role } from "@microsoft/omnichannel-chat-sdk/lib/core/messaging/OmnichannelMessage";
import createOmnichannelMessage from "@microsoft/omnichannel-chat-sdk/lib/utils/createOmnichannelMessage";
import { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import { ConversationEndEntity } from "../../../common/Constants";
import { BroadcastEvent } from "../../../common/telemetry/TelemetryConstants";
import { TelemetryManager } from "../../../common/telemetry/TelemetryManager";
import { defaultTelemetryConfiguration } from "../../../common/telemetry/defaultConfigs/defaultTelemetryConfiguration";
import { getStateFromCache, getWidgetCacheIdfromProps } from "../../../common/utils";
import { ChatContextStore } from "../../../contexts/ChatContextStore";
import { FacadeChatSDKStore } from "../../../contexts/FacadeChatSDKStore";
import { ConversationState } from "../../../contexts/common/ConversationState";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { StartChatFailureType } from "../../../contexts/common/StartChatFailureType";
import { createReducer } from "../../../contexts/createReducer";
import { getLiveChatWidgetContextInitialState } from "../../../contexts/common/LiveChatWidgetContextInitialState";
import AudioNotificationStateful from "../../footerstateful/audionotificationstateful/AudioNotificationStateful";
import * as adapter from "../common/createAdapter";
import { isCachedChatRestorable } from "../common/isCachedChatRestorable";
import type { ILiveChatWidgetProps } from "../interfaces/ILiveChatWidgetProps";
import { LiveChatWidgetStateful } from "./LiveChatWidgetStateful";

jest.mock("botframework-webchat", () => ({ Components: { Composer: ({ children }: React.PropsWithChildren) => children } }));
jest.mock("../common/initWebChatComposer", () => ({ initWebChatComposer: () => ({}) }));
jest.mock("../common/createFooter", () => ({ createFooter: () => null }));
jest.mock("../common/createInternetConnectionChangeHandler");
jest.mock("../common/initCallingSdk", () => ({ initCallingSdk: async () => false }));
jest.mock("../../../common/telemetry/TelemetryHelper");

function message(role: Role.User | Role.Agent, edited: boolean) {
    const customer = role === Role.User;
    return createOmnichannelMessage({
        id: edited ? `${role}-edited` : "new",
        threadId: "thread",
        sender: { kind: "communicationUser", communicationUserId: customer ? "customer" : "agent" },
        recipient: { kind: "communicationUser", communicationUserId: "customer" },
        senderDisplayName: customer ? "Customer" : "Agent",
        type: "Text",
        message: "Test",
        metadata: { tags: customer ? "ChannelId-lcw,FromCustomer" : "ChannelId-lcw,public" },
        version: edited ? "2" : "1",
        createdOn: new Date(1000),
        ...(edited && { editedOn: new Date(2000) })
    }, { liveChatVersion: LiveChatVersion.V2 });
}

const widgetProps = (widgetId: string) => ({
    chatSDK: new OmnichannelChatSDK({ orgId: "org", orgUrl: "https://org.example", widgetId }, { telemetry: { disable: true } }),
    telemetryConfig: { ...defaultTelemetryConfiguration, telemetryDisabled: true },
    controlProps: { skipBroadcastChannelInit: true, hideWebChatContainer: true }
});

afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
});

it("keeps customer and agent edits silent and counts the next incoming message once after a reset", () => {
    const props = widgetProps("messages");
    const state = getLiveChatWidgetContextInitialState(props);
    state.appStates.conversationState = ConversationState.Active;
    state.appStates.isMinimized = true;
    const dispatch = jest.fn();
    const onNewMessage = jest.fn<void, [(message: OmnichannelMessage) => void, { disablePolling: boolean }]>();
    const facade = { getChatSDK: () => props.chatSDK, onNewMessage, onAgentEndSession: jest.fn() };
    const broadcast = jest.spyOn(BroadcastService, "postMessage").mockImplementation(jest.fn());
    const widget = (unreadMessageCount: number) => (
        <ChatContextStore.Provider value={[{ ...state, appStates: { ...state.appStates, unreadMessageCount } }, dispatch]}>
            <FacadeChatSDKStore.Provider value={[facade, jest.fn()]}>
                <LiveChatWidgetStateful {...props} />
            </FacadeChatSDKStore.Provider>
        </ChatContextStore.Provider>
    );
    const { rerender } = render(widget(1));
    rerender(widget(0));
    expect(onNewMessage).toHaveBeenCalledTimes(1);
    const receive = onNewMessage.mock.calls[0][0];
    dispatch.mockClear();
    broadcast.mockClear();

    const customerEdit = message(Role.User, true);
    const agentEdit = message(Role.Agent, true);
    expect(customerEdit).toMatchObject({ role: Role.User, resourceType: ResourceType.MessageUpdate });
    expect(agentEdit).toMatchObject({ role: Role.Agent, resourceType: ResourceType.MessageUpdate });
    receive(customerEdit);
    receive(agentEdit);
    expect(dispatch).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();

    const incoming = message(Role.Agent, false);
    expect(incoming.role).toBe(Role.Agent);
    receive(incoming);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_UNREAD_MESSAGE_COUNT, payload: 1 });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith({ eventName: BroadcastEvent.NewMessageNotification });
});

function restoreWidget(props: ILiveChatWidgetProps, facade: object) {
    TelemetryManager.InternalTelemetryData = { lcwRuntimeId: "restore" };
    jest.spyOn(BroadcastService, "postMessage").mockImplementation(event => BroadcastService.getAnyMessage().next(event));
    return function Widget({ state }: { state: ReturnType<typeof getLiveChatWidgetContextInitialState> }) {
        // Seed the reducer's in-memory copy too, so a previous mount cannot end this chat.
        const reducer = createReducer();
        const store = React.useReducer(reducer, state, initial => reducer(initial, { type: LiveChatWidgetActionType.SET_WIDGET_STATE, payload: initial }));
        return (
            <ChatContextStore.Provider value={store}>
                <FacadeChatSDKStore.Provider value={[facade, jest.fn()]}>
                    <LiveChatWidgetStateful {...props} />
                </FacadeChatSDKStore.Provider>
            </ChatContextStore.Provider>
        );
    };
}

async function beginAuthRestore(conversationState: ConversationState, options: {
    cachedAuth?: boolean;
    localAuth?: boolean;
    signedOut?: boolean;
    ended?: boolean;
    duringLookup?: boolean[];
    failLookup?: "same" | "replaced" | "unavailable";
} = {}) {
    const { cachedAuth = false, localAuth = false, signedOut = false, ended = false, duringLookup = [] } = options;
    const chatConfig = {
        ChatWidgetLanguage: undefined, DataMaskingInfo: undefined, LiveChatVersion: 2,
        LiveChatConfigAuthSettings: { msdyn_javascriptclientfunction: "getAuthToken" },
        LiveWSAndLiveChatEngJoin: { msdyn_authenticatedsigninoptional: "true", msdyn_postconversationsurveyenable: "false" },
        allowedFileExtensions: "", maxUploadFileSize: ""
    };
    const props = { ...widgetProps(`auth-${expect.getState().currentTestName}`), chatConfig };
    const { chatSDK } = props;
    const cacheId = getWidgetCacheIdfromProps(props);
    const initial = getLiveChatWidgetContextInitialState(props);
    const saved = getLiveChatWidgetContextInitialState(props);
    const liveChatContext = { requestId: "saved", sessionId: "session", chatToken: { chatId: "chat" } };
    const freshContext = { requestId: "new", sessionId: "new-session", chatToken: { chatId: "new-chat" } };
    initial.appStates.isUserAuthenticated = localAuth;
    saved.appStates.isUserAuthenticated = cachedAuth;
    if (ended) {
        saved.appStates.conversationEndedBy = ConversationEndEntity.Agent;
    }
    saved.appStates.conversationState = conversationState;
    saved.domainStates.liveChatContext = liveChatContext;
    if (conversationState === ConversationState.Active) {
        saved.domainStates.chatToken = liveChatContext.chatToken;
    } else {
        saved.appStates.startChatFailed = true;
        saved.domainStates.startChatFailureType = StartChatFailureType.ConversationDetailsRetrievalFailure;
    }
    const transition = (isAuthenticated: boolean, requestId = liveChatContext.requestId) => act(() =>
        BroadcastService.getAnyMessage().next({
            eventName: isAuthenticated ? BroadcastEvent.MidConversationAuthSucceeded : BroadcastEvent.MidConversationAuthReset,
            payload: { isAuthenticated, requestId }
        }));
    let finishLookup!: () => void;
    const getAuthToken = jest.fn(async () => {
        if (duringLookup.length) {
            await new Promise<void>(resolve => { finishLookup = resolve; });
        }
        return signedOut ? null : `test.${btoa("{}")}.test`;
    });
    const facade = new FacadeChatSDK({
        chatSDK, chatConfig, isAuthenticated: true, isSDKMocked: false,
        getAuthToken
    }, false);
    const start = jest.spyOn(chatSDK, "startChat").mockImplementation(async params => {
        const context = params?.liveChatContext ?? freshContext;
        chatSDK.requestId = context.requestId;
        chatSDK.sessionId = context.sessionId ?? null;
        if (options.failLookup) {
            throw new ChatSDKError(ChatSDKErrorName.ConversationDetailsRetrievalFailure, 503);
        }
    });
    const authenticate = jest.spyOn(chatSDK, "authenticateChat").mockResolvedValue(undefined);
    const getToken = jest.spyOn(chatSDK, "getChatToken").mockResolvedValue(signedOut ? freshContext.chatToken : liveChatContext.chatToken);
    if (options.failLookup === "replaced") {
        getToken.mockResolvedValue(freshContext.chatToken);
    } else if (options.failLookup === "unavailable") {
        getToken.mockRejectedValue(new ChatSDKError(ChatSDKErrorName.UninitializedChatSDK));
    }
    jest.spyOn(chatSDK, "getCurrentLiveChatContext").mockResolvedValue(freshContext);
    jest.spyOn(chatSDK, "getLiveChatConfig").mockResolvedValue(chatConfig);
    const onNewMessage = jest.spyOn(chatSDK, "onNewMessage").mockResolvedValue(undefined);
    jest.spyOn(chatSDK, "onAgentEndSession").mockResolvedValue(undefined);
    let finishAdapter!: () => void;
    const create = jest.spyOn(adapter, "createAdapter").mockImplementation(() =>
        new Promise(resolve => { finishAdapter = () => resolve({}); }));
    const Widget = restoreWidget(props, facade);
    let deliverAuth!: () => void;
    let latest = initial;
    const broadcast = jest.spyOn(BroadcastService, "postMessage").mockImplementation(event => {
        if (event.eventName === BroadcastEvent.MidConversationAuthSucceeded || event.eventName === BroadcastEvent.MidConversationAuthReset) {
            deliverAuth = () => BroadcastService.getAnyMessage().next(event);
        } else {
            if (event.eventName === cacheId) {
                latest = event.payload;
            }
            BroadcastService.getAnyMessage().next(event);
        }
    });
    render(<Widget state={initial} />);
    const launcher = await screen.findByText("Let's Chat!");
    BroadcastService.postMessage({ eventName: cacheId, payload: saved });
    fireEvent.click(launcher);
    if (duringLookup.length) {
        await waitFor(() => expect(getAuthToken).toHaveBeenCalledTimes(1));
        expect(start).not.toHaveBeenCalled();
        expect(chatSDK.requestId).not.toBe(liveChatContext.requestId);
        duringLookup.forEach(value => transition(value));
        finishLookup();
    }
    if (options.failLookup) {
        await waitFor(() => expect(latest.appStates.conversationState).toBe(ConversationState.Error));
        expect(getStateFromCache(cacheId).domainStates.liveChatContext).toEqual(liveChatContext);
        expect(create).not.toHaveBeenCalled();
    } else {
        await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    }
    expect(start.mock.calls[0][0]?.liveChatContext).toEqual(signedOut ? undefined : liveChatContext);
    expect(start.mock.calls[0][0]?.wasAuthenticated).toBe(cachedAuth);
    const expectAuth = (expected: boolean) => {
        expect(latest.appStates.isUserAuthenticated).toBe(expected);
        expect(getLiveChatWidgetContextInitialState(props).appStates.isUserAuthenticated).toBe(expected);
    };
    const replay = async () => {
        await act(async () => { finishAdapter(); });
        const restored = getStateFromCache(cacheId);
        expect(restored.appStates.conversationState).toBe(ended ? ConversationState.InActive : ConversationState.Active);
        return restored.domainStates.liveChatContext;
    };
    return {
        chatSDK, getToken, authenticate, liveChatContext, freshContext, transition, deliver: () => act(deliverAuth),
        replay, expectAuth, onNewMessage, broadcast, cacheId
    };
}

it("keeps edits silent after an authenticated retry and notifies once for the next agent message", async () => {
    const restore = await beginAuthRestore(ConversationState.Error);
    restore.deliver();
    expect(await restore.replay()).toEqual(restore.liveChatContext);
    restore.expectAuth(true);
    await waitFor(() => expect(restore.onNewMessage).toHaveBeenCalledTimes(1));
    const receive = restore.onNewMessage.mock.calls[0][0];
    act(() => BroadcastService.getAnyMessage().next({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
    const unread = () => getStateFromCache(restore.cacheId).appStates.unreadMessageCount;
    expect(unread()).toBe(0);

    const play = jest.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    // Limit the audio component's subscription to this test's broadcast stream.
    const stop = new Subject<void>();
    const listen = BroadcastService.getMessageByEventName;
    jest.spyOn(BroadcastService, "getMessageByEventName").mockImplementationOnce(name => listen(name).pipe(takeUntil(stop)));
    const notifications = () => restore.broadcast.mock.calls.filter(([event]) => event.eventName === BroadcastEvent.NewMessageNotification);
    try {
        render(<AudioNotificationStateful isAudioMuted={false} />);
        restore.broadcast.mockClear();
        for (const role of [Role.User, Role.Agent] as const) {
            act(() => { receive(message(role, true)); });
            expect(unread()).toBe(0);
            expect(restore.broadcast).not.toHaveBeenCalledWith(expect.objectContaining({ eventName: BroadcastEvent.UnreadMessageCount }));
            expect(notifications()).toHaveLength(0);
            expect(play).not.toHaveBeenCalled();
        }
        act(() => { receive(message(Role.Agent, false)); });
        expect(unread()).toBe(1);
        expect(restore.broadcast).toHaveBeenCalledWith(expect.objectContaining({ eventName: BroadcastEvent.UnreadMessageCount, payload: "1" }));
        expect(notifications()).toHaveLength(1);
        expect(play).toHaveBeenCalledTimes(1);
        restore.expectAuth(true);
    } finally {
        stop.next();
    }
});

it.each([ConversationState.Active, ConversationState.Error, ConversationState.Loading].flatMap(conversationState =>
    [true, false].map(beforeReplay => ({ conversationState, beforeReplay }))
))("retains cross-tab authentication for state $conversationState (before replay: $beforeReplay)", async ({ conversationState, beforeReplay }) => {
    const restore = await beginAuthRestore(conversationState);
    expect(restore.authenticate).toHaveBeenCalledTimes(1);
    restore.expectAuth(false);
    if (beforeReplay) {
        restore.deliver();
        restore.expectAuth(true);
    }
    expect(await restore.replay()).toEqual(restore.liveChatContext);
    if (!beforeReplay) {
        restore.expectAuth(false);
        restore.deliver();
    }
    restore.expectAuth(true);
});

it.each([false, true])("keeps the latest same-chat transition during adapter setup (authenticated: %s)", async authenticated => {
    const restore = await beginAuthRestore(ConversationState.Error, { cachedAuth: !authenticated });
    restore.transition(!authenticated);
    restore.transition(authenticated);
    restore.expectAuth(authenticated);
    await restore.replay();
    restore.expectAuth(authenticated);
});

it.each([false, true])("keeps the latest same-chat transition during token lookup (authenticated: %s)", async authenticated => {
    const restore = await beginAuthRestore(ConversationState.Active, { cachedAuth: !authenticated, duringLookup: [!authenticated, authenticated] });
    await restore.replay();
    restore.expectAuth(authenticated);
});

it.each([ConversationState.Active, ConversationState.Error].flatMap(conversationState =>
    [false, true].map(authenticated => ({ conversationState, authenticated }))
))("keeps the latest event after a failed lookup from $conversationState (authenticated: $authenticated)", async ({ conversationState, authenticated }) => {
    const restore = await beginAuthRestore(conversationState, {
        cachedAuth: !authenticated, localAuth: !authenticated, duringLookup: [!authenticated, authenticated], failLookup: "same"
    });
    restore.expectAuth(authenticated);
});

it.each(["replaced", "unavailable"] as const)("keeps the retry without a pending sign-in if the chat token is %s", async failLookup => {
    const restore = await beginAuthRestore(ConversationState.Active, { duringLookup: [true], failLookup });
    restore.expectAuth(false);
});

it("ignores a pending sign-in for an ended chat after a failed lookup", async () => {
    const restore = await beginAuthRestore(ConversationState.Loading, { ended: true, duringLookup: [true], failLookup: "same" });
    restore.expectAuth(false);
});

it("does not replay the signed-in chat when the facade starts a new chat after sign-out", async () => {
    const restore = await beginAuthRestore(ConversationState.Loading, { cachedAuth: true, signedOut: true });
    restore.deliver();
    restore.expectAuth(false);
    expect(await restore.replay()).toEqual(restore.freshContext);
    restore.expectAuth(false);
});

it.each([false, true])("replays the saved flag without a same-chat transition (cached: %s)", async cachedAuth => {
    const restore = await beginAuthRestore(ConversationState.Active, { cachedAuth, localAuth: !cachedAuth });
    restore.expectAuth(cachedAuth);
    restore.transition(!cachedAuth, "other");
    expect(await restore.replay()).toEqual(restore.liveChatContext);
    restore.expectAuth(cachedAuth);
});

it.each([false, true])("ignores a reconnect broadcast without a request ID during restore (cached: %s)", async cachedAuth => {
    const restore = await beginAuthRestore(ConversationState.Active, { cachedAuth, localAuth: !cachedAuth });
    restore.expectAuth(cachedAuth);
    act(() => BroadcastService.getAnyMessage().next({
        eventName: cachedAuth ? BroadcastEvent.MidConversationAuthReset : BroadcastEvent.MidConversationAuthSucceeded,
        payload: { isAuthenticated: !cachedAuth, isStartChatComplete: true, isReconnect: true }
    }));
    restore.expectAuth(cachedAuth);
    expect(await restore.replay()).toEqual(restore.liveChatContext);
    restore.expectAuth(cachedAuth);
});

it.each(["request", "session", "chat"])("does not carry a delivered sign-in into a different %s", async changed => {
    const restore = await beginAuthRestore(ConversationState.Error);
    restore.deliver();
    restore.expectAuth(true);
    if (changed === "request") {
        restore.chatSDK.requestId = restore.freshContext.requestId;
    } else if (changed === "session") {
        restore.chatSDK.sessionId = restore.freshContext.sessionId;
    } else {
        restore.getToken.mockResolvedValue(restore.freshContext.chatToken);
    }
    await restore.replay();
    restore.expectAuth(false);
});

it("does not restore cached authentication for an ended chat", async () => {
    const restore = await beginAuthRestore(ConversationState.Active, { cachedAuth: true, ended: true });
    await restore.replay();
    restore.expectAuth(false);
});

it("ignores a late restore sign-in after the SDK leaves that chat", async () => {
    const restore = await beginAuthRestore(ConversationState.Active);
    await restore.replay();
    restore.chatSDK.requestId = restore.freshContext.requestId;
    restore.deliver();
    restore.expectAuth(false);
});

it.each([ConversationState.Error, ConversationState.Loading])("keeps a failed %s chat restorable throughout a retry", async conversationState => {
    const base = widgetProps(`retry-${conversationState}`);
    const props = { ...base, controlProps: { ...base.controlProps, hideErrorUIPane: conversationState === ConversationState.Loading } };
    const initial = getLiveChatWidgetContextInitialState(props);
    const liveChatContext = { requestId: "saved", chatToken: { chatId: "chat" } };
    initial.appStates.conversationState = conversationState;
    initial.appStates.startChatFailed = true;
    initial.domainStates.widgetElementId = "oc-lcw";
    initial.domainStates.liveChatContext = liveChatContext;
    initial.domainStates.startChatFailureType = StartChatFailureType.ConversationDetailsRetrievalFailure;
    let finishLookup!: () => void;
    let failStart!: () => void;
    const facade = {
        getChatSDK: () => props.chatSDK,
        getConversationDetails: jest.fn(() => new Promise(resolve => { finishLookup = () => resolve({}); })),
        startChat: jest.fn(() => new Promise((_, reject) => {
            failStart = () => reject(new ChatSDKError(ChatSDKErrorName.ConversationInitializationFailure));
        })),
        destroy: jest.fn()
    };
    const Widget = restoreWidget(props, facade);
    const { unmount } = render(<Widget state={initial} />);
    await waitFor(() => expect(facade.getConversationDetails).toHaveBeenCalledTimes(1));
    const duringLookup = getLiveChatWidgetContextInitialState(props);
    finishLookup();
    await waitFor(() => expect(facade.startChat).toHaveBeenCalledTimes(1));
    const duringStart = getLiveChatWidgetContextInitialState(props);
    failStart();
    await waitFor(() => expect(getLiveChatWidgetContextInitialState(props).appStates.startChatFailed).toBe(true));
    expect(isCachedChatRestorable(getLiveChatWidgetContextInitialState(props))).toBe(false);
    unmount();

    expect([duringLookup, duringStart].map(isCachedChatRestorable)).toEqual([true, true]);
    render(<Widget state={duringStart} />);
    await waitFor(() => expect(facade.getConversationDetails).toHaveBeenCalledTimes(2));
    finishLookup();
    await waitFor(() => expect(facade.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext })));
    failStart();
    await waitFor(() => expect(getLiveChatWidgetContextInitialState(props).appStates.startChatFailed).toBe(true));
});

it.each([true, false])("lets the customer close after repeated failures and reopen with hideErrorUIPane (outside hours: %s)", async outsideHours => {
    const base = widgetProps(`restore-${outsideHours}`);
    const props = {
        ...base,
        controlProps: { ...base.controlProps, hideErrorUIPane: true },
        confirmationPaneProps: { controlProps: { confirmButtonAriaLabel: "Confirm close" } }
    };
    const cacheId = getWidgetCacheIdfromProps(props);
    const initial = getLiveChatWidgetContextInitialState(props);
    initial.appStates.conversationState = ConversationState.Active;
    initial.appStates.outsideOperatingHours = outsideHours;
    initial.appStates.isUserAuthenticated = true;
    initial.domainStates.liveChatContext = { requestId: "saved", chatToken: { chatId: "chat" } };
    const facade = {
        getChatSDK: () => props.chatSDK,
        getConversationDetails: jest.fn().mockResolvedValue({}),
        startChat: jest.fn().mockRejectedValueOnce(new ChatSDKError(ChatSDKErrorName.ConversationDetailsRetrievalFailure, 503))
            .mockRejectedValueOnce(new ChatSDKError(ChatSDKErrorName.ConversationDetailsRetrievalFailure, 503))
            .mockRejectedValue(new ChatSDKError(ChatSDKErrorName.ConversationInitializationFailure)),
        getPreChatSurvey: jest.fn().mockResolvedValue(""),
        onNewMessage: jest.fn(),
        onAgentEndSession: jest.fn(),
        destroy: jest.fn()
    };
    const Widget = restoreWidget(props, facade);
    const { unmount } = render(<Widget state={initial} />);
    await screen.findByText("We are unable to load chat at this time.");
    const failed = getStateFromCache(cacheId);
    expect(failed.appStates.conversationState).toBe(ConversationState.Loading);
    expect(isCachedChatRestorable(failed)).toBe(true);
    unmount();
    render(<Widget state={failed} />);
    await waitFor(() => expect(facade.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: initial.domainStates.liveChatContext })));
    await waitFor(() => expect(isCachedChatRestorable(getStateFromCache(cacheId))).toBe(true));
    await screen.findByText("We are unable to load chat at this time.");
    fireEvent.click(screen.getByRole("button", { name: /close/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm close" }));
    const launcher = await screen.findByText(outsideHours ? "We're Offline" : "Let's Chat!");
    const closed = getStateFromCache(cacheId);
    expect(closed.appStates.conversationState).toBe(ConversationState.Closed);
    expect(closed.appStates.isUserAuthenticated).toBe(false);
    expect(closed.domainStates.liveChatContext).toBeUndefined();
    expect(closed.domainStates.startChatFailureType).toBe(StartChatFailureType.Generic);
    expect(isCachedChatRestorable(closed)).toBe(false);

    fireEvent.click(launcher);
    if (outsideHours) {
        await waitFor(() => expect(getStateFromCache(cacheId).appStates.conversationState).toBe(ConversationState.OutOfOffice));
        expect(facade.startChat).toHaveBeenCalledTimes(2);
    } else {
        await waitFor(() => expect(facade.startChat).toHaveBeenCalledTimes(3));
        expect(facade.startChat.mock.calls[2][0].liveChatContext).toBeUndefined();
    }
});
