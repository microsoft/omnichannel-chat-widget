import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { Md5 } from "md5-typescript";

// A token-only snapshot can precede the request ID, and a reconnect can refresh its ID.
export const chatKeys = (state?: ILiveChatWidgetContext, reconnectId?: string): string[] => {
    const context = state?.domainStates?.liveChatContext;
    const ids = [context?.requestId, context?.chatToken?.chatId, state?.domainStates?.chatToken?.chatId,
        state?.appStates?.reconnectId, reconnectId];
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && !!id))].map(id => Md5.init(id));
};

// A request ID distinguishes a replacement from a token added to a reconnect-only chat.
export const enrichedReconnect = (saved: ILiveChatWidgetContext | undefined, previous?: string) => {
    const reconnectId = saved?.appStates?.reconnectId;
    const token = saved?.domainStates?.chatToken;
    return reconnectId && token?.chatId && !saved.domainStates.liveChatContext?.requestId &&
        previous === Md5.init(reconnectId) ? token : undefined;
};

// A second tab can add a token while this tab still knows only the reconnect ID.
export const reconcileReconnectEdit = (saved: ILiveChatWidgetContext | undefined, next: ILiveChatWidgetContext | undefined, previous?: string) => {
    const token = enrichedReconnect(saved, previous);
    if (!token || !next?.domainStates || next.appStates?.reconnectId !== saved?.appStates?.reconnectId) {
        return;
    }
    const context = next.domainStates.liveChatContext;
    const tokenId = context?.chatToken?.chatId ?? next.domainStates.chatToken?.chatId;
    if (tokenId || context?.requestId) {
        return tokenId === token.chatId ? next : undefined;
    }
    return { ...next, domainStates: { ...next.domainStates, chatToken: token } };
};
