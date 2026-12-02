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

jest.mock("../../hooks/useChatContextStore");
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
    ConfirmationPane: ({ controlProps }: { controlProps: IConfirmationPaneControlProps }) =>
        <button onClick={controlProps.onConfirm}>Confirm</button>
}));

describe("persistent chat confirmation", () => {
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
    });
});
