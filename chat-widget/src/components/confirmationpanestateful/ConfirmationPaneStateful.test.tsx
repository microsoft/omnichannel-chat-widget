import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ConfirmationState, ConversationEndEntity, ConversationMode } from "../../common/Constants";
import { ConversationState } from "../../contexts/common/ConversationState";
import type { IConfirmationPaneControlProps } from "@microsoft/omnichannel-chat-components/lib/types/components/confirmationpane/interfaces/IConfirmationPaneControlProps";
import type { ILiveChatWidgetContext } from "../../contexts/common/ILiveChatWidgetContext";
import { LiveChatWidgetActionType } from "../../contexts/common/LiveChatWidgetActionType";
import { TelemetryHelper } from "../../common/telemetry/TelemetryHelper";
import { TelemetryEvent } from "../../common/telemetry/TelemetryConstants";
import ConfirmationPaneStateful from "./ConfirmationPaneStateful";
import useChatContextStore from "../../hooks/useChatContextStore";
import { executeReducer } from "../../contexts/createReducer";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";

jest.mock("../../hooks/useChatContextStore");
jest.mock("../../contexts/createReducer");
jest.mock("../../common/telemetry/TelemetryHelper");
jest.mock("../dimlayer/DimLayer", () => ({ DimLayer: () => null }));
jest.mock("../../common/utils", () => ({
    createTimer: () => ({ milliSecondsElapsed: 0 }),
    preventFocusToMoveOutOfElement: () => jest.fn(),
    findAllFocusableElement: () => [],
    findParentFocusableElementsWithoutChildContainer: () => [],
    setTabIndices: jest.fn()
}));
jest.mock("@microsoft/omnichannel-chat-components", () => ({
    BroadcastService: { postMessage: jest.fn() },
    ConfirmationPane: ({ controlProps }: { controlProps: IConfirmationPaneControlProps }) =>
        <button onClick={controlProps.onConfirm}>Confirm</button>
}));

describe("persistent chat confirmation", () => {
    beforeEach(() => {
        (executeReducer as jest.Mock).mockImplementation((state: ILiveChatWidgetContext) => state);
    });

    afterEach(() => {
        cleanup();
        jest.clearAllMocks();
    });

    it.each([undefined, false, true, "true"])("does not end live persistent chat even when v3-only customer End is %p", async (v3AllowEnd) => {
        const dispatch = jest.fn();
        const chatConfig = {
            LiveWSAndLiveChatEngJoin: {
                msdyn_conversationmode: ConversationMode.Persistent,
                msdyn_enablecustomerclosepersistentchat: v3AllowEnd
            },
            LcwFcbConfiguration: { lcwPersistentChatCustomerEndEnabled: true }
        };
        const state = {
            domainStates: {
                confirmationState: ConfirmationState.NotSet,
                liveChatConfig: chatConfig
            },
            appStates: {
                conversationState: ConversationState.Active,
                conversationEndedBy: ConversationEndEntity.NotSet
            }
        } as ILiveChatWidgetContext;
        const useStore = useChatContextStore as jest.MockedFunction<typeof useChatContextStore>;
        useStore.mockReturnValue([state, dispatch]);
        render(<ConfirmationPaneStateful />);

        await act(async () => screen.getByRole("button", { name: "Confirm" }).click());

        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_MINIMIZED, payload: true });
        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_CONFIRMATION_STATE, payload: ConfirmationState.NotSet });
        expect(dispatch).not.toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_CONFIRMATION_STATE, payload: ConfirmationState.Ok });
        expect(TelemetryHelper.logActionEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.ConversationEndedByCustomer }));
        expect(TelemetryHelper.logActionEventToAllTelemetry).not.toHaveBeenCalled();
        expect(BroadcastService.postMessage).toHaveBeenCalledWith({ eventName: TelemetryEvent.HeaderMinimizeButtonClicked });
    });

    it("preserves ordinary chat confirmation and customer-ended telemetry", async () => {
        const dispatch = jest.fn();
        const state = {
            domainStates: { confirmationState: ConfirmationState.NotSet },
            appStates: {
                conversationState: ConversationState.Active,
                conversationEndedBy: ConversationEndEntity.NotSet
            }
        } as ILiveChatWidgetContext;
        (useChatContextStore as jest.Mock).mockReturnValue([state, dispatch]);
        render(<ConfirmationPaneStateful />);

        await act(async () => screen.getByRole("button", { name: "Confirm" }).click());

        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_CONFIRMATION_STATE, payload: ConfirmationState.Ok });
        expect(dispatch).not.toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_MINIMIZED, payload: true });
        expect(TelemetryHelper.logActionEvent).toHaveBeenCalledWith(expect.anything(),
            expect.objectContaining({ Event: TelemetryEvent.ConversationEndedByCustomer }));
    });

    it("does not minimize when a disconnect arrives after rendering the confirmation", async () => {
        const dispatch = jest.fn();
        const state = {
            domainStates: {
                confirmationState: ConfirmationState.NotSet,
                liveChatConfig: { LiveWSAndLiveChatEngJoin: { msdyn_conversationmode: ConversationMode.Persistent } }
            },
            appStates: {
                conversationState: ConversationState.Active,
                conversationEndedBy: ConversationEndEntity.NotSet
            }
        } as ILiveChatWidgetContext;
        (useChatContextStore as jest.Mock).mockReturnValue([state, dispatch]);
        render(<ConfirmationPaneStateful />);
        (executeReducer as jest.Mock).mockReturnValue({
            ...state,
            appStates: { ...state.appStates, chatDisconnectEventReceived: true }
        });

        await act(async () => screen.getByRole("button", { name: "Confirm" }).click());

        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_CONFIRMATION_STATE, payload: ConfirmationState.Ok });
        expect(dispatch).not.toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_MINIMIZED, payload: true });
    });
});
