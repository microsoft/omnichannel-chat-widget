import React from "react";
import { act, render, waitFor } from "@testing-library/react";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { OmnichannelChatSDK } from "@microsoft/omnichannel-chat-sdk";
import { E2VVOptions, LiveWorkItemState } from "../../common/Constants";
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

function setup(outsideOperatingHours: boolean, conversationState: ConversationState, context?: typeof liveChatContext, popoutReconnectId?: string, autoReconnect = false) {
    const config = { orgId: "org", orgUrl: "https://org.example", widgetId: "widget" };
    const sdk = Object.assign(new OmnichannelChatSDK(config), {
        omnichannelConfig: config,
        getConversationDetails: jest.fn(),
        getChatReconnectContext: jest.fn(),
        startChat: jest.fn(() => new Promise<void>(() => undefined)),
        onNewMessage: jest.fn(),
        onAgentEndSession: jest.fn()
    });
    const props = {
        chatSDK: sdk,
        chatConfig: {
            ChatWidgetLanguage: {}, DataMaskingInfo: {}, LiveChatConfigAuthSettings: {},
            LiveChatVersion: 2, allowedFileExtensions: "", maxUploadFileSize: "",
            LiveWSAndLiveChatEngJoin: {
                OutOfOperatingHours: String(outsideOperatingHours),
                msdyn_callingoptions: E2VVOptions.NoCalling,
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
    saved.domainStates.liveChatContext = context;
    saved.appStates.unreadMessageCount = 3;
    defaultClientDataStoreProvider(30).setData(key, JSON.stringify(saved));
    // Deliver broadcasts synchronously through the normal storage subscription.
    jest.spyOn(BroadcastService, "postMessage").mockImplementation(message => BroadcastService.getAnyMessage().next(message));
    return { sdk, props, read: () => getLiveChatWidgetContextInitialState(props) };
}

describe("cached chat restore on reload", () => {
    afterEach(() => {
        jest.restoreAllMocks();
        localStorage.clear();
    });

    it.each([
        { outsideHours: false, popoutReconnectId: undefined },
        { outsideHours: true, popoutReconnectId: undefined },
        { outsideHours: true, popoutReconnectId: "reconnect" }
    ])("retries the saved chat after a reload during lookup (%j)", async ({ outsideHours, popoutReconnectId }) => {
        const { sdk, props, read } = setup(outsideHours, ConversationState.Active, liveChatContext, popoutReconnectId);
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
        const { sdk, props } = setup(true, ConversationState.Active, liveChatContext, savedId, true);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockResolvedValue({ reconnectId: "current" });
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "current" })));
        first.unmount();

        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(2);
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ reconnectId: "current" }));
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
