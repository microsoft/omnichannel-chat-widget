import { ConversationState } from "./ConversationState";
import { ILiveChatWidgetProps } from "../../components/livechatwidget/interfaces/ILiveChatWidgetProps";
import { StartChatFailureType } from "./StartChatFailureType";
import { getLiveChatWidgetContextInitialState } from "./LiveChatWidgetContextInitialState";

const mockGetData = jest.fn();

jest.mock("../../common/storage/default/defaultClientDataStoreProvider", () => ({
    defaultClientDataStoreProvider: () => ({ getData: mockGetData })
}));

jest.mock("../../common/utils", () => ({
    ...jest.requireActual("../../common/utils"),
    getWidgetCacheIdfromProps: () => "widget-cache-id"
}));

// Outside operating hours, the reload resets every cached chat that is not live to Closed. A restore that
// failed on the conversation details lookup can still be live, so it must stay restorable after the reload.
describe("getLiveChatWidgetContextInitialState outside operating hours", () => {
    const props = { chatConfig: { LiveWSAndLiveChatEngJoin: { OutOfOperatingHours: "True" } } } as unknown as ILiveChatWidgetProps;
    const liveChatContext = { requestId: "request-id", chatToken: { chatId: "chat-id" } };
    const cache = (conversationState: ConversationState, startChatFailureType: StartChatFailureType) => JSON.stringify({
        appStates: { conversationState, isMinimized: false },
        domainStates: { liveChatContext, startChatFailureType },
        uiStates: {}
    });

    beforeEach(() => mockGetData.mockReset());

    it("should keep a chat whose restore failed on the conversation details lookup", () => {
        mockGetData.mockReturnValue(cache(ConversationState.Error, StartChatFailureType.ConversationDetailsRetrievalFailure));

        const state = getLiveChatWidgetContextInitialState(props);

        expect(state.appStates.conversationState).toBe(ConversationState.Error);
        expect(state.appStates.isMinimized).toBe(false);
    });

    it("should close a chat that failed for another reason", () => {
        mockGetData.mockReturnValue(cache(ConversationState.Error, StartChatFailureType.Generic));

        const state = getLiveChatWidgetContextInitialState(props);

        expect(state.appStates.conversationState).toBe(ConversationState.Closed);
        expect(state.appStates.isMinimized).toBeUndefined();
    });
});
