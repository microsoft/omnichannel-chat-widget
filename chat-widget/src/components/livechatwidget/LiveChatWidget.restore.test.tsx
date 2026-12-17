import React from "react";
import { act, render, waitFor } from "@testing-library/react";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { OmnichannelChatSDK } from "@microsoft/omnichannel-chat-sdk";
import { E2VVOptions, LiveWorkItemState, StorageType } from "../../common/Constants";
import { BroadcastEvent } from "../../common/telemetry/TelemetryConstants";
import { defaultClientDataStoreProvider } from "../../common/storage/default/defaultClientDataStoreProvider";
import { getWidgetCacheIdfromProps } from "../../common/utils";
import { ConversationState } from "../../contexts/common/ConversationState";
import { getLiveChatWidgetContextInitialState } from "../../contexts/common/LiveChatWidgetContextInitialState";
import LiveChatWidget from "./LiveChatWidget";

jest.mock("@microsoft/omnichannel-chat-sdk", () => ({ OmnichannelChatSDK: jest.fn(), ChatSDKError: class extends Error {} }));
jest.mock("botframework-webchat", () => ({ Components: { Composer: () => null } }));
jest.mock("./common/initWebChatComposer", () => ({ initWebChatComposer: jest.fn() }));
jest.mock("./common/registerTelemetryLoggers", () => ({ registerTelemetryLoggers: jest.fn() }));
jest.mock("./common/createInternetConnectionChangeHandler", () => ({ createInternetConnectionChangeHandler: jest.fn() }));
jest.mock("../../common/telemetry/TelemetryHelper");
jest.mock("../../firstresponselatency/FirstMessageTrackerFromBot");

const liveChatContext = { requestId: "saved", chatToken: { chatId: "chat" } };

function setup(outsideOperatingHours: boolean, conversationState: ConversationState, context?: typeof liveChatContext,
    { popoutReconnectId, autoReconnect = false, signedOut = false, useSessionStorage = false }:
    { popoutReconnectId?: string; autoReconnect?: boolean; signedOut?: boolean; useSessionStorage?: boolean } = {}) {
    const config = { orgId: "org", orgUrl: "https://org.example", widgetId: "widget" };
    const sdk = Object.assign(new OmnichannelChatSDK(config), {
        omnichannelConfig: config,
        getConversationDetails: jest.fn(),
        getChatReconnectContext: jest.fn(),
        startChat: jest.fn(() => new Promise<void>(() => undefined)),
        getCurrentLiveChatContext: jest.fn(),
        createChatAdapter: jest.fn(() => new Promise(() => undefined)),
        onNewMessage: jest.fn(),
        onAgentEndSession: jest.fn()
    });
    const props = {
        chatSDK: sdk,
        useSessionStorage,
        getAuthToken: async () => null,
        chatConfig: {
            ChatWidgetLanguage: {}, DataMaskingInfo: {}, LiveChatConfigAuthSettings: signedOut ? { msdyn_javascriptclientfunction: "getAuthToken" } : {},
            LiveChatVersion: 2, allowedFileExtensions: "", maxUploadFileSize: "",
            LiveWSAndLiveChatEngJoin: {
                OutOfOperatingHours: String(outsideOperatingHours),
                msdyn_callingoptions: E2VVOptions.NoCalling,
                msdyn_authenticatedsigninoptional: String(signedOut),
                msdyn_enablechatreconnect: String(autoReconnect)
            }
        },
        controlProps: { skipBroadcastChannelInit: true, hideStartChatButton: !!popoutReconnectId || autoReconnect, hideReconnectChatPane: autoReconnect },
        telemetryConfig: { chatWidgetVersion: "test", chatComponentVersion: "test", OCChatSDKVersion: "test" }
    };
    const key = getWidgetCacheIdfromProps(props);
    const saved = getLiveChatWidgetContextInitialState(props);
    saved.appStates.conversationState = conversationState;
    saved.appStates.hideStartChatButton = props.controlProps.hideStartChatButton;
    saved.appStates.reconnectId = popoutReconnectId;
    saved.appStates.isUserAuthenticated = signedOut;
    saved.domainStates.liveChatContext = context;
    saved.appStates.unreadMessageCount = 3;
    defaultClientDataStoreProvider(30, useSessionStorage ? StorageType.sessionStorage : StorageType.localStorage).setData(key, JSON.stringify(saved));
    // Deliver broadcasts synchronously through the normal storage subscription.
    const post = jest.spyOn(BroadcastService, "postMessage").mockImplementation(message => BroadcastService.getAnyMessage().next(message));
    return { sdk, props, key, post, read: () => getLiveChatWidgetContextInitialState(props) };
}

describe("cached chat restore on reload", () => {
    afterEach(() => {
        jest.restoreAllMocks();
        localStorage.clear();
        sessionStorage.clear();
    });

    it.each([
        { outsideHours: false, popoutReconnectId: undefined },
        { outsideHours: true, popoutReconnectId: undefined },
        { outsideHours: true, popoutReconnectId: "reconnect" }
    ])("retries the saved chat after a reload during lookup (%j)", async ({ outsideHours, popoutReconnectId }) => {
        const { sdk, props, read } = setup(outsideHours, ConversationState.Active, liveChatContext, { popoutReconnectId });
        sdk.getConversationDetails.mockReturnValueOnce(new Promise(() => undefined))
            .mockResolvedValueOnce({ state: LiveWorkItemState.Active });
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext }));
        first.unmount();

        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(2);
        const params = popoutReconnectId ? { reconnectId: popoutReconnectId } : { liveChatContext };
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining(params));
        expect(read().appStates.conversationState).toBe(ConversationState.Active);
    });

    it.each([undefined, "previous"])("retries an after-hours popout when reconnect supplies a new ID during restore (%#)", async savedId => {
        const { sdk, props, read } = setup(true, ConversationState.Active, liveChatContext, { popoutReconnectId: savedId, autoReconnect: true });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockResolvedValueOnce({ reconnectId: "current" }).mockResolvedValueOnce({});
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "current" })));
        first.unmount();

        expect(read().appStates.reconnectId).toBe("current");
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(2);
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ reconnectId: "current" }));
    });

    it("persists custom context and minimize updates during a pending lookup", async () => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext);
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalled());
        const customContext = { contextVariables: { topic: "order" } };
        act(() => {
            BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: customContext });
            BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } });
        });
        expect(read().domainStates.customContext).toEqual(customContext);
        expect(read().appStates).toMatchObject({ conversationState: ConversationState.Active, isMinimized: true });
    });

    it("keeps a pending restore update in session storage and accepts another tab's update", async () => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Active, liveChatContext, { useSessionStorage: true });
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        post.mockImplementation(() => undefined);
        render(<LiveChatWidget {...props} />);
        const messages = BroadcastService.getAnyMessage();
        act(() => messages.next({ eventName: BroadcastEvent.SetCustomContext, payload: { topic: "local" } }));
        expect(read().domainStates.customContext).toEqual({ topic: "local" });
        expect(localStorage.getItem(key)).toBeNull();
        const other = read();
        other.domainStates.customContext = { topic: "other" };
        const update = { eventName: key, payload: other, restoreWriterId: "other-tab" };
        act(() => messages.next(update));
        expect(read().domainStates.customContext).toEqual({ topic: "other" });
    });

    it.each([false, true])("invalidates the saved chat before the SDK starts a fresh chat on sign-out (legacyRoot: %s)", async legacyRoot => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, { signedOut: true });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        let atStart: ReturnType<typeof read> | undefined;
        let atAdapter: ReturnType<typeof read> | undefined;
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        sdk.startChat.mockImplementationOnce(() => {
            atStart = read();
            return Promise.resolve();
        });
        sdk.createChatAdapter.mockImplementationOnce(() => {
            atAdapter = read();
            return new Promise(() => undefined);
        });
        await act(async () => { render(<LiveChatWidget {...props} />, { legacyRoot }); });
        expect(atStart?.appStates.isUserAuthenticated).toBe(false);
        expect(atStart?.domainStates.liveChatContext).toBeUndefined();
        expect(atAdapter?.domainStates.liveChatContext).toEqual(replacement);
        expect(atAdapter?.appStates.conversationState).toBe(ConversationState.Active);
    });

    it.each(["reset", "replacement"])("reloads before the sign-out %s broadcast reaches storage", async phase => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Active, liveChatContext, { signedOut: true });
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        if (phase === "replacement") {
            sdk.startChat.mockResolvedValueOnce(undefined);
        }
        post.mockImplementation(message => {
            if (message.eventName !== key) {
                BroadcastService.getAnyMessage().next(message);
            }
        });
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(phase === "reset" ? sdk.startChat : sdk.createChatAdapter).toHaveBeenCalled());
        const messages = post.mock.calls.map(([message]) => message).filter(message => message.eventName === key);
        expect(messages.length).toBeGreaterThan(1);
        // A queued snapshot of the signed-in chat can arrive just before unload.
        act(() => BroadcastService.getAnyMessage().next(messages[0]));
        first.unmount();
        expect(read().appStates.isUserAuthenticated).toBe(false);
        expect(read().domainStates.liveChatContext).toEqual(phase === "reset" ? undefined : replacement);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        if (phase === "reset") {
            expect(sdk.getConversationDetails).toHaveBeenCalledTimes(1);
            expect(sdk.startChat).toHaveBeenCalledTimes(1);
        } else {
            expect(sdk.getConversationDetails).toHaveBeenNthCalledWith(2, { liveChatContext: replacement });
            expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: replacement }));
        }
    });

    it.each([undefined, "previous"])("retries only the replacement chat after sign-out during restore (%#)", async popoutReconnectId => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, { popoutReconnectId, signedOut: true });
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        let finishStart!: () => void;
        sdk.startChat.mockReturnValueOnce(new Promise<void>(resolve => { finishStart = resolve; }));
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ wasAuthenticated: true })));
        expect(sdk.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "previous" }));
        expect(sdk.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(read().appStates.reconnectId).toBeUndefined();
        expect(read().appStates.unreadMessageCount).toBe(0);
        await act(async () => { finishStart(); });
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        first.unmount();
        expect(read().domainStates.liveChatContext).toEqual(replacement);
        expect(read().appStates.isUserAuthenticated).toBe(false);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: replacement }));
    });

    it("saves a failed restore even when the error pane uses Loading", async () => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockRejectedValueOnce(new Error("Start failed"));
        await act(async () => {
            render(<LiveChatWidget {...props} controlProps={{ ...props.controlProps, hideErrorUIPane: true }} />);
        });
        expect(read().appStates).toMatchObject({ conversationState: ConversationState.Loading, startChatFailed: true });
    });

    it.each([undefined, liveChatContext])("does not promote an unrelated Loading snapshot to a restore (%#)", async context => {
        const { sdk, props, read } = setup(false, ConversationState.Loading, context);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).not.toHaveBeenCalled();
        expect(sdk.startChat).not.toHaveBeenCalled();
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
    });

    it.each([LiveWorkItemState.Closed, LiveWorkItemState.WrapUp])("clears a %s chat instead of retrying it", async state => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext);
        sdk.getConversationDetails.mockResolvedValue({ state });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(read().appStates.unreadMessageCount).toBe(0);
        expect(sdk.startChat).not.toHaveBeenCalled();
    });
});
