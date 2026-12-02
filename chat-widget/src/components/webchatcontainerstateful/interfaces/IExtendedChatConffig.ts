export interface ExtendedChatConfig {
    LcwFcbConfiguration?: LcwFcbConfiguration;
    LiveChatConfigAuthSettings?: LiveChatConfigAuthSettings;
    LiveWSAndLiveChatEngJoin?: {
        msdyn_conversationmode?: string;
        msdyn_enablepersistentchatpreviousconversations?: string;
        msdyn_enablecustomerclosepersistentchat?: boolean | string;
    };
}

// Types for better type safety
interface LcwFcbConfiguration {
    lcwPersistentChatHistoryEnabled?: boolean;
    lcwPersistentChatCustomerEndEnabled?: boolean | string;
}

interface LiveChatConfigAuthSettings {
    msdyn_javascriptclientfunction?: string;
}