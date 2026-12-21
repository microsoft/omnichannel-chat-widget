import { ConversationState } from "../../../contexts/common/ConversationState";
import { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { StartChatFailureType } from "../../../contexts/common/StartChatFailureType";
import { isCachedChatRestorable } from "./isCachedChatRestorable";

const createState = (conversationState: ConversationState, startChatFailureType?: StartChatFailureType, liveChatContext: unknown = { requestId: "request-id" }): ILiveChatWidgetContext => ({
    appStates: { conversationState },
    domainStates: { liveChatContext, startChatFailureType }
} as ILiveChatWidgetContext);

// A restore that failed on the conversation details lookup leaves the widget in Error (Loading when hideErrorUIPane
// is set), but the conversation can still be live. A reload must try the restore again, or the customer loses the chat.
describe("isCachedChatRestorable", () => {
    it("restores an Active chat", () => {
        expect(isCachedChatRestorable(createState(ConversationState.Active))).toBe(true);
    });

    it("restores a chat whose restore failed on the conversation details lookup", () => {
        expect(isCachedChatRestorable(createState(ConversationState.Error, StartChatFailureType.ConversationDetailsRetrievalFailure))).toBe(true);
        expect(isCachedChatRestorable(createState(ConversationState.Loading, StartChatFailureType.ConversationDetailsRetrievalFailure))).toBe(true);
    });

    it("does not restore a chat that failed for another reason", () => {
        expect(isCachedChatRestorable(createState(ConversationState.Error, StartChatFailureType.Generic))).toBe(false);
        expect(isCachedChatRestorable(createState(ConversationState.Error))).toBe(false);
        expect(isCachedChatRestorable(createState(ConversationState.Loading, StartChatFailureType.Generic))).toBe(false);
    });

    it("does not restore a closed chat, even after a lookup failure", () => {
        expect(isCachedChatRestorable(createState(ConversationState.Closed, StartChatFailureType.ConversationDetailsRetrievalFailure))).toBe(false);
        expect(isCachedChatRestorable(createState(ConversationState.Postchat, StartChatFailureType.ConversationDetailsRetrievalFailure))).toBe(false);
    });

    it("does not restore without a cached liveChatContext", () => {
        expect(isCachedChatRestorable(createState(ConversationState.Active, undefined, null))).toBe(false);
        expect(isCachedChatRestorable(createState(ConversationState.Error, StartChatFailureType.ConversationDetailsRetrievalFailure, {}))).toBe(false);
    });
});
