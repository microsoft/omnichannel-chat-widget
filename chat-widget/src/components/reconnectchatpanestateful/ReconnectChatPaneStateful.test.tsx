import "@testing-library/jest-dom";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ConversationState } from "../../contexts/common/ConversationState";
import { IReconnectChatPaneControlProps } from "@microsoft/omnichannel-chat-components/lib/types/components/reconnectchatpane/interfaces/IReconnectChatPaneControlProps";
import { LiveChatWidgetActionType } from "../../contexts/common/LiveChatWidgetActionType";
import React from "react";
import { ReconnectChatPaneStateful } from "./ReconnectChatPaneStateful";
import { TelemetryEvent } from "../../common/telemetry/TelemetryConstants";
import { TelemetryHelper } from "../../common/telemetry/TelemetryHelper";
import useChatContextStore from "../../hooks/useChatContextStore";
import useFacadeChatSDKStore from "../../hooks/useFacadeChatSDKStore";

jest.mock("../../hooks/useChatContextStore");
jest.mock("../../hooks/useFacadeChatSDKStore");
jest.mock("../../common/telemetry/TelemetryHelper");
jest.mock("../../common/utils", () => ({
    createTimer: () => ({ milliSecondsElapsed: 100 }),
    setFocusOnElement: jest.fn()
}));

jest.mock("@microsoft/omnichannel-chat-components", () => ({
    ReconnectChatPane: ({ controlProps }: { controlProps: IReconnectChatPaneControlProps }) => (
        <div>
            <button data-testid="continue" onClick={controlProps.onContinueChat}>Continue</button>
            <button data-testid="start-new" onClick={controlProps.onStartNewChat}>Start new</button>
        </div>
    )
}));

const reconnectId = "previous-reconnect-id";
const mockDispatch = jest.fn();
const mockInitStartChat = jest.fn();
const mockCloseReconnectChat = jest.fn();
const mockChatSDK = { requestId: "previous-request-id", getPreChatSurvey: jest.fn() };

const createDeferred = () => {
    let resolve: () => void = () => undefined;
    let reject: (reason: Error) => void = () => undefined;
    const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const flushPromises = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

describe("ReconnectChatPaneStateful background cleanup", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockInitStartChat.mockResolvedValue(undefined);
        mockCloseReconnectChat.mockResolvedValue(undefined);
        mockChatSDK.requestId = "previous-request-id";
        mockChatSDK.getPreChatSurvey.mockResolvedValue(undefined);
        (useChatContextStore as jest.Mock).mockReturnValue([{
            domainStates: { globalDir: "ltr", initialChatSdkRequestId: "new-request-id" },
            appStates: { reconnectId }
        }, mockDispatch]);
        (useFacadeChatSDKStore as jest.Mock).mockReturnValue([{
            getChatSDK: () => mockChatSDK,
            closeReconnectChat: mockCloseReconnectChat
        }]);
    });

    afterEach(cleanup);

    it.each(["resolves", "rejects"])("starts the new chat before previous cleanup %s", async (outcome) => {
        const close = createDeferred();
        mockCloseReconnectChat.mockReturnValue(close.promise);
        render(<ReconnectChatPaneStateful initStartChat={mockInitStartChat} />);

        fireEvent.click(screen.getByTestId("start-new"));
        await flushPromises();

        expect(mockCloseReconnectChat).toHaveBeenCalledTimes(1);
        expect(mockCloseReconnectChat).toHaveBeenCalledWith(reconnectId);
        expect(mockInitStartChat).toHaveBeenCalledWith();
        expect(mockDispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_RECONNECT_ID, payload: undefined });
        expect(mockChatSDK.requestId).toBe("new-request-id");
        expect(TelemetryHelper.logActionEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            Event: TelemetryEvent.ReconnectChatPreviousChatCloseCompleted
        }));

        if (outcome === "rejects") {
            close.reject(new Error("close failed"));
        } else {
            close.resolve();
        }
        await flushPromises();

        expect(mockInitStartChat).toHaveBeenCalledTimes(1);
        expect(mockChatSDK.requestId).toBe("new-request-id");
        expect(TelemetryHelper.logActionEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            Event: outcome === "rejects"
                ? TelemetryEvent.ReconnectChatPreviousChatCloseFailed
                : TelemetryEvent.ReconnectChatPreviousChatCloseCompleted
        }));
    });

    it("displays the pre-chat survey while cleanup is still pending", async () => {
        const close = createDeferred();
        mockCloseReconnectChat.mockReturnValue(close.promise);
        mockChatSDK.getPreChatSurvey.mockResolvedValue("pre-chat-survey");
        render(<ReconnectChatPaneStateful initStartChat={mockInitStartChat} />);

        fireEvent.click(screen.getByTestId("start-new"));
        await flushPromises();

        expect(mockCloseReconnectChat).toHaveBeenCalledWith(reconnectId);
        expect(mockDispatch).toHaveBeenCalledWith({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE,
            payload: ConversationState.Prechat
        });
        expect(mockInitStartChat).not.toHaveBeenCalled();

        close.resolve();
        await flushPromises();

        expect(mockInitStartChat).not.toHaveBeenCalled();
    });

    it("does not close a conversation when continue is chosen", async () => {
        render(<ReconnectChatPaneStateful initStartChat={mockInitStartChat} />);

        fireEvent.click(screen.getByTestId("continue"));
        await flushPromises();

        expect(mockCloseReconnectChat).not.toHaveBeenCalled();
        expect(mockInitStartChat).toHaveBeenCalledWith({ reconnectId });
    });

    it("does not attempt cleanup without a previous reconnect id", async () => {
        (useChatContextStore as jest.Mock).mockReturnValue([{
            domainStates: { globalDir: "ltr" },
            appStates: {}
        }, mockDispatch]);
        render(<ReconnectChatPaneStateful initStartChat={mockInitStartChat} />);

        fireEvent.click(screen.getByTestId("start-new"));
        await flushPromises();

        expect(mockCloseReconnectChat).not.toHaveBeenCalled();
        expect(mockInitStartChat).toHaveBeenCalledWith();
    });
});
