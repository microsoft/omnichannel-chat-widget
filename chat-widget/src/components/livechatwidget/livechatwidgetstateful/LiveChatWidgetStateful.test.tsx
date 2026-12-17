import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ChatSDKError, ChatSDKErrorName, OmnichannelChatSDK } from "@microsoft/omnichannel-chat-sdk";
import LiveChatVersion from "@microsoft/omnichannel-chat-sdk/lib/core/LiveChatVersion";
import type OmnichannelMessage from "@microsoft/omnichannel-chat-sdk/lib/core/messaging/OmnichannelMessage";
import { ResourceType, Role } from "@microsoft/omnichannel-chat-sdk/lib/core/messaging/OmnichannelMessage";
import createOmnichannelMessage from "@microsoft/omnichannel-chat-sdk/lib/utils/createOmnichannelMessage";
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
        const store = React.useReducer(createReducer(), state);
        return (
            <ChatContextStore.Provider value={store}>
                <FacadeChatSDKStore.Provider value={[facade, jest.fn()]}>
                    <LiveChatWidgetStateful {...props} />
                </FacadeChatSDKStore.Provider>
            </ChatContextStore.Provider>
        );
    };
}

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
