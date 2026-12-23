import { ChatCacheReadError, getWidgetCacheIdfromProps, isNullOrUndefined } from "../../common/utils";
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
import { executeReducer } from "../../contexts/createReducer";
import { getLiveChatWidgetContextInitialState } from "../../contexts/common/LiveChatWidgetContextInitialState";
import { getMockChatSDKIfApplicable } from "./common/getMockChatSDKIfApplicable";
import { isPersistentChatEnabled } from "./common/liveChatConfigUtils";
import overridePropsOnMockIfApplicable from "./common/overridePropsOnMockIfApplicable";
import { registerTelemetryLoggers } from "./common/registerTelemetryLoggers";
import { trackRestoreAction } from "./common/cachedChatRestore";
import { useChatTokenRenewal } from "./common/useChatTokenRenewal";

const initialState = (props: ILiveChatWidgetProps) => {
    try {
        return getLiveChatWidgetContextInitialState(props);
    } catch (error) {
        if (error instanceof ChatCacheReadError) {
            return undefined;
        }
        throw error;
    }
};

const reduceWidget = (state: ILiveChatWidgetContext | undefined, action: ILiveChatWidgetAction | { initial: ILiveChatWidgetContext }) => {
    if ("initial" in action) {
        return state ?? action.initial;
    }
    return state && executeReducer(state, action);
};

export const LiveChatWidget = (props: ILiveChatWidgetProps) => {
    const [state, dispatch] = useReducer(reduceWidget, props, initialState);
    const pending = !state;
    useEffect(() => {
        if (!pending) {
            return;
        }
        // Never mount the cache publisher with a synthetic Closed state. Retry once
        // after the current writes, then only on a relevant storage change or focus.
        const key = getWidgetCacheIdfromProps(props);
        let timer: number | undefined;
        const schedule = () => {
            timer ??= window.setTimeout(() => {
                timer = undefined;
                const initial = initialState(props);
                if (initial) {
                    dispatch({ initial });
                }
            }, 50);
        };
        const onStorage = (event: StorageEvent) => {
            if (!event.key || event.key === key || event.key.startsWith(`${key}:checkpoint:`) ||
                (event.newValue === null && event.key.startsWith(`${key}:writer:`))) {
                schedule();
            }
        };
        schedule();
        window.addEventListener("storage", onStorage);
        window.addEventListener("focus", schedule);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener("storage", onStorage);
            window.removeEventListener("focus", schedule);
        };
    }, [pending, props]);
    return state ? <InitializedWidget widgetProps={props} state={state} dispatch={dispatch} /> : <></>;
};

interface InitializedWidgetProps {
    widgetProps: ILiveChatWidgetProps;
    state: ILiveChatWidgetContext;
    dispatch: Dispatch<ILiveChatWidgetAction>;
}

const InitializedWidget = ({ widgetProps, state, dispatch }: InitializedWidgetProps) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [adapter, setAdapter]: [any, (adapter: any) => void] = useState(undefined);

    const [facadeChatSDK, setFacadeChatSDK]: [FacadeChatSDK | undefined, (facadeChatSDK: FacadeChatSDK) => void] = useState<FacadeChatSDK | undefined>(undefined);
    const dispatchWidgetAction = useCallback((action: ILiveChatWidgetAction) => {
        if (facadeChatSDK) {
            trackRestoreAction(facadeChatSDK, action);
        }
        dispatch(action);
    }, [facadeChatSDK, dispatch]);

    const chatSDK = getMockChatSDKIfApplicable(widgetProps.chatSDK, widgetProps?.mock);

    const disableReauthentication = widgetProps.featureConfigProps?.disableReauthentication === true;

    overridePropsOnMockIfApplicable(widgetProps);

    if (!widgetProps.chatConfig) {
        throw new Error("chatConfig is required");
    }

    // Check configuration flags
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hasAuthClientFn = !!((widgetProps.chatConfig?.LiveChatConfigAuthSettings as any)?.msdyn_javascriptclientfunction);
    const persistentChatEnabled = isPersistentChatEnabled(widgetProps.chatConfig?.LiveWSAndLiveChatEngJoin?.msdyn_conversationmode);

    // isAuthenticatedChat determines if FacadeChatSDK should require authentication:
    // REGULAR AUTH FLOW (config-based):
    // - Persistent chat enabled ? always authenticated
    // - Auth settings exist ? authenticated from start
    const isAuthenticatedChat = persistentChatEnabled || hasAuthClientFn;

    if (!facadeChatSDK) {
        setFacadeChatSDK(new FacadeChatSDK(
            {
                "chatSDK": chatSDK,
                "chatConfig": widgetProps.chatConfig,
                "isAuthenticated": isAuthenticatedChat,
                "getAuthToken": widgetProps?.getAuthToken,
                //when type is not undefined, it means the SDK is mocked
                "isSDKMocked": !isNullOrUndefined(widgetProps?.mock?.type),
            }, disableReauthentication));
    }

    useEffect(() => {
        return registerTelemetryLoggers(widgetProps, dispatch);
    }, [dispatch]);

    useChatTokenRenewal(facadeChatSDK, state, dispatch, getWidgetCacheIdfromProps(widgetProps));

    return (
        <FacadeChatSDKStore.Provider value={[facadeChatSDK, setFacadeChatSDK]}>
            <ChatSDKStore.Provider value={chatSDK}>
                <ChatAdapterStore.Provider value={[adapter, setAdapter]}>
                    <ChatContextStore.Provider value={[state, dispatchWidgetAction]}>
                        <LiveChatWidgetStateful {...widgetProps} />
                    </ChatContextStore.Provider>
                </ChatAdapterStore.Provider>
            </ChatSDKStore.Provider>
        </FacadeChatSDKStore.Provider>
    );
};

export default LiveChatWidget;