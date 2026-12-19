import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { Md5 } from "md5-typescript";

// A token-only snapshot can precede the request ID, and a reconnect can refresh its ID.
export const chatKeys = (state?: ILiveChatWidgetContext, reconnectId?: string): string[] => {
    const context = state?.domainStates?.liveChatContext;
    const ids = [context?.requestId, context?.chatToken?.chatId, state?.domainStates?.chatToken?.chatId,
        state?.appStates?.reconnectId, reconnectId];
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && !!id))].map(id => Md5.init(id));
};
