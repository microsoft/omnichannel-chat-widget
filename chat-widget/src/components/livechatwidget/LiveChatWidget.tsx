import React, { Dispatch, useCallback, useEffect, useReducer, useState } from "react";

import { ChatAdapterStore } from "../../contexts/ChatAdapterStore";
import { ChatContextStore } from "../../contexts/ChatContextStore";
import { ChatSDKStore } from "../../contexts/ChatSDKStore";
import { FacadeChatSDK } from "../../common/facades/FacadeChatSDK";
import { FacadeChatSDKStore } from "../../contexts/FacadeChatSDKStore";
import { ILiveChatWidgetAction } from "../../contexts/common/ILiveChatWidgetAction";
import { ILiveChatWidgetContext } from "../../contexts/common/ILiveChatWidgetContext";
import { ILiveChatWidgetProps } from "./interfaces/ILiveChatWidgetProps";
import LiveChatWidgetStateful from "./livechatwidgetstateful/LiveChatWidgetStateful";
import { createReducer } from "../../contexts/createReducer";
import { getLiveChatWidgetContextInitialState } from "../../contexts/common/LiveChatWidgetContextInitialState";
import { getMockChatSDKIfApplicable } from "./common/getMockChatSDKIfApplicable";
import { getWidgetCacheIdfromProps, isNullOrUndefined } from "../../common/utils";
import { isPersistentChatEnabled } from "./common/liveChatConfigUtils";
import overridePropsOnMockIfApplicable from "./common/overridePropsOnMockIfApplicable";
import { registerTelemetryLoggers } from "./common/registerTelemetryLoggers";
import { trackRestoreAction } from "./common/cachedChatRestore";
import { useChatTokenRenewal } from "./common/useChatTokenRenewal";

export const LiveChatWidget = (props: ILiveChatWidgetProps) => {

    const reducer = createReducer();
    const [state, dispatch]: [ILiveChatWidgetContext, Dispatch<ILiveChatWidgetAction>] = useReducer(reducer, props, getLiveChatWidgetContextInitialState);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [adapter, setAdapter]: [any, (adapter: any) => void] = useState(undefined);

    const [facadeChatSDK, setFacadeChatSDK]: [FacadeChatSDK | undefined, (facadeChatSDK: FacadeChatSDK) => void] = useState<FacadeChatSDK | undefined>(undefined);
    const dispatchWidgetAction = useCallback((action: ILiveChatWidgetAction) => {
        if (facadeChatSDK) {
            trackRestoreAction(facadeChatSDK, action);
        }
        dispatch(action);
    }, [facadeChatSDK, dispatch]);

    const chatSDK = getMockChatSDKIfApplicable(props.chatSDK, props?.mock);

    const disableReauthentication = props.featureConfigProps?.disableReauthentication === true;

    overridePropsOnMockIfApplicable(props);

    if (!props.chatConfig) {
        throw new Error("chatConfig is required");
    }

    // Check configuration flags
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hasAuthClientFn = !!((props.chatConfig?.LiveChatConfigAuthSettings as any)?.msdyn_javascriptclientfunction);
    const persistentChatEnabled = isPersistentChatEnabled(props.chatConfig?.LiveWSAndLiveChatEngJoin?.msdyn_conversationmode);

    // isAuthenticatedChat determines if FacadeChatSDK should require authentication:
    // REGULAR AUTH FLOW (config-based):
    // - Persistent chat enabled ? always authenticated
    // - Auth settings exist ? authenticated from start
    const isAuthenticatedChat = persistentChatEnabled || hasAuthClientFn;

    if (!facadeChatSDK) {
        setFacadeChatSDK(new FacadeChatSDK(
            {
                "chatSDK": chatSDK,
                "chatConfig": props.chatConfig,
                "isAuthenticated": isAuthenticatedChat,
                "getAuthToken": props?.getAuthToken,
                //when type is not undefined, it means the SDK is mocked
                "isSDKMocked": !isNullOrUndefined(props?.mock?.type),
            }, disableReauthentication));
    }

    useEffect(() => {
        return registerTelemetryLoggers(props, dispatch);
    }, [dispatch]);

    useChatTokenRenewal(facadeChatSDK, state, dispatch, getWidgetCacheIdfromProps(props));

    return (
        <FacadeChatSDKStore.Provider value={[facadeChatSDK, setFacadeChatSDK]}>
            <ChatSDKStore.Provider value={chatSDK}>
                <ChatAdapterStore.Provider value={[adapter, setAdapter]}>
                    <ChatContextStore.Provider value={[state, dispatchWidgetAction]}>
                        <LiveChatWidgetStateful {...props} />
                    </ChatContextStore.Provider>
                </ChatAdapterStore.Provider>
            </ChatSDKStore.Provider>
        </FacadeChatSDKStore.Provider>
    );
};

export default LiveChatWidget;