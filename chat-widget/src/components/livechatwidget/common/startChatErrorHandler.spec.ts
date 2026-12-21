import { ChatSDKError, ChatSDKErrorName, OmnichannelChatSDK } from "@microsoft/omnichannel-chat-sdk";
import { WidgetLoadCustomErrorString, WidgetLoadTelemetryMessage } from "../../../common/Constants";

import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ConversationState } from "../../../contexts/common/ConversationState";
import { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import type { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { ILiveChatWidgetProps } from "../interfaces/ILiveChatWidgetProps";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { StartChatFailureType } from "../../../contexts/common/StartChatFailureType";
import { TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";
import { createReducer } from "../../../contexts/createReducer";
import { defaultTelemetryConfiguration } from "../../../common/telemetry/defaultConfigs/defaultTelemetryConfiguration";
import { handleStartChatError } from "./startChatErrorHandler";
import { initStartChat } from "./startChat";

describe("saved chat restore errors", () => {
    const liveChatContext = { requestId: "saved-request", chatToken: { chatId: "saved-chat" } };
    const chatConfig = {
        ChatWidgetLanguage: undefined,
        DataMaskingInfo: undefined,
        LiveChatConfigAuthSettings: undefined,
        LiveChatVersion: 2,
        LiveWSAndLiveChatEngJoin: undefined,
        allowedFileExtensions: "",
        maxUploadFileSize: ""
    };
    const saved = {
        appStates: { conversationState: ConversationState.Active },
        domainStates: { liveChatContext, customContext: { source: "restore" } }
    } as ILiveChatWidgetContext;

    beforeEach(() => {
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
    });

    const createFacade = () => {
        const chatSDK = new OmnichannelChatSDK(
            { orgId: "org", orgUrl: "https://org.example", widgetId: "widget" },
            { telemetry: { disable: true } }
        );
        const facade = new FacadeChatSDK({
            chatSDK,
            chatConfig,
            isAuthenticated: false,
            isSDKMocked: false
        }, false);
        return { facade, props: { chatSDK, telemetryConfig: defaultTelemetryConfiguration } };
    };

    const restoreWithLookupFailure = async (status: number) => {
        const { facade, props } = createFacade();
        const { chatSDK } = props;
        const getLWIDetails = jest.fn().mockRejectedValue({ response: { status } });
        chatSDK.OCClient = { getLWIDetails };
        chatSDK.isInitialized = true;
        const dispatch = jest.fn();
        const local = { ...saved, domainStates: { ...saved.domainStates, liveChatContext: undefined } };

        await initStartChat(facade, dispatch, jest.fn(), local, props, { liveChatContext }, saved);

        expect(getLWIDetails).toHaveBeenCalledWith(liveChatContext.requestId, expect.anything());
        return { dispatch, chatToken: await facade.getChatToken(), requestId: chatSDK.requestId };
    };

    it("keeps the context from another tab when the SDK lookup returns 503", async () => {
        const { dispatch, chatToken, requestId } = await restoreWithLookupFailure(503);
        expect(chatToken).toEqual(liveChatContext.chatToken);
        expect(requestId).toBe(liveChatContext.requestId);

        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: liveChatContext });
        expect(dispatch).not.toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: undefined });
        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE, payload: StartChatFailureType.ConversationDetailsRetrievalFailure });
        expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: LiveChatWidgetActionType.SET_WIDGET_STATE }));
    });

    it.each([false, true])("keeps the saved authentication flag (%s) over conflicting tab state after a failed lookup", async cachedAuth => {
        const { facade, props } = createFacade();
        const start = jest.spyOn(facade, "startChat").mockRejectedValue(new ChatSDKError(ChatSDKErrorName.ConversationDetailsRetrievalFailure, 503));
        const cached = { ...saved, appStates: { ...saved.appStates, isUserAuthenticated: cachedAuth } };
        const liveChatConfig = {
            ...chatConfig,
            LiveChatConfigAuthSettings: { msdyn_javascriptclientfunction: "getAuthToken" },
            LiveWSAndLiveChatEngJoin: { msdyn_authenticatedsigninoptional: "true" }
        };
        let local: ILiveChatWidgetContext = {
            ...saved,
            appStates: { ...saved.appStates, isUserAuthenticated: !cachedAuth },
            domainStates: { ...saved.domainStates, liveChatContext: undefined, liveChatConfig }
        };
        const reducer = createReducer();
        await initStartChat(facade, action => { local = reducer(local, action); }, jest.fn(), local, props, { liveChatContext }, cached);
        expect(start).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext, wasAuthenticated: cachedAuth }));

        const retry = new FacadeChatSDK({
            chatSDK: props.chatSDK,
            chatConfig: liveChatConfig,
            isAuthenticated: true,
            isSDKMocked: false,
            getAuthToken: async () => null
        }, false);
        const sdkStart = jest.spyOn(props.chatSDK, "startChat").mockRejectedValue(new ChatSDKError(ChatSDKErrorName.ConversationInitializationFailure));
        await initStartChat(retry, jest.fn(), jest.fn(), local, props, { liveChatContext: local.domainStates.liveChatContext });
        expect(sdkStart.mock.calls[0][0]?.liveChatContext).toEqual(cachedAuth ? undefined : liveChatContext);
        expect(sdkStart.mock.calls[0][0]?.wasAuthenticated).toBe(cachedAuth);
    });

    it.each([
        [ChatSDKErrorName.InvalidConversation, false],
        [ChatSDKErrorName.ClosedConversation, true],
        [ChatSDKErrorName.ConversationInitializationFailure, false]
    ] as const)("does not carry authentication from an abandoned cross-tab retry into another chat (%s, hidden: %s)", async (error, hideStartChatButton) => {
        const { facade, props } = createFacade();
        const start = jest.spyOn(facade, "startChat").mockRejectedValue(new ChatSDKError(error));
        jest.spyOn(facade, "getPreChatSurvey").mockResolvedValue("survey");
        const failed = {
            ...saved,
            appStates: { ...saved.appStates, conversationState: ConversationState.Error, isUserAuthenticated: true },
            domainStates: { ...saved.domainStates, startChatFailureType: StartChatFailureType.ConversationDetailsRetrievalFailure }
        };
        let local: ILiveChatWidgetContext = {
            ...saved,
            appStates: { ...saved.appStates, conversationState: ConversationState.Loading, hideStartChatButton, isUserAuthenticated: false },
            domainStates: {
                ...saved.domainStates,
                liveChatContext: undefined,
                liveChatConfig: { ...chatConfig, LiveWSAndLiveChatEngJoin: { msdyn_authenticatedsigninoptional: "true" } }
            }
        };
        const reducer = createReducer();
        await initStartChat(facade, action => { local = reducer(local, action); }, jest.fn(), local, props, { liveChatContext }, failed);
        expect(start).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext, wasAuthenticated: true }));

        const next = { requestId: "another-request", chatToken: { chatId: "another-chat" } };
        await initStartChat(facade, jest.fn(), jest.fn(), local, props, { liveChatContext: next });
        expect(start).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: next, wasAuthenticated: false }));
    });

    it("clears the saved context when the SDK lookup returns 404", async () => {
        const { dispatch, chatToken, requestId } = await restoreWithLookupFailure(404);

        expect(chatToken).toEqual({});
        expect(requestId).not.toBe(liveChatContext.requestId);
        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT, payload: undefined });
        expect(dispatch).toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Closed });
        expect(dispatch).not.toHaveBeenCalledWith({ type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE, payload: StartChatFailureType.ConversationDetailsRetrievalFailure });
    });

    it.each([ChatSDKErrorName.InvalidConversation, ChatSDKErrorName.ClosedConversation])(
        "opens pre-chat for a hidden launcher after the SDK confirms %s", async error => {
            const { facade, props } = createFacade();
            jest.spyOn(facade, "startChat").mockRejectedValue(new ChatSDKError(error));
            jest.spyOn(facade, "getPreChatSurvey").mockResolvedValue("survey");
            let state: ILiveChatWidgetContext = { ...saved, appStates: { ...saved.appStates, hideStartChatButton: true, isUserAuthenticated: true } };
            const reducer = createReducer();

            await initStartChat(facade, action => { state = reducer(state, action); }, jest.fn(), state, { ...props, controlProps: { hideStartChatButton: true } }, { liveChatContext });

            expect(state.domainStates.liveChatContext).toBeUndefined();
            expect(state.appStates.isUserAuthenticated).toBe(false);
            expect(state.appStates.conversationState).toBe(ConversationState.Prechat);
            expect(facade.startChat).toHaveBeenCalledTimes(1);
        }
    );

    it("starts once without the expired context when the hidden launcher has no survey", async () => {
        const { facade, props } = createFacade();
        jest.spyOn(facade, "startChat").mockRejectedValueOnce(new ChatSDKError(ChatSDKErrorName.InvalidConversation, 404))
            .mockRejectedValue(new ChatSDKError(ChatSDKErrorName.ConversationInitializationFailure));
        jest.spyOn(facade, "getPreChatSurvey").mockResolvedValue("");
        const state = {
            ...saved,
            appStates: { ...saved.appStates, hideStartChatButton: true, isUserAuthenticated: true },
            domainStates: {
                ...saved.domainStates,
                liveChatConfig: { ...chatConfig, LiveWSAndLiveChatEngJoin: { msdyn_authenticatedsigninoptional: "true" } },
                startChatFailureType: StartChatFailureType.ConversationDetailsRetrievalFailure
            }
        };
        const dispatch = jest.fn();

        await initStartChat(facade, dispatch, jest.fn(), state, { ...props, controlProps: { hideStartChatButton: true } }, { liveChatContext });

        expect(facade.startChat).toHaveBeenCalledTimes(2);
        expect(facade.startChat).toHaveBeenNthCalledWith(1, expect.objectContaining({ liveChatContext, wasAuthenticated: true }));
        expect(facade.startChat).toHaveBeenLastCalledWith(expect.objectContaining({ wasAuthenticated: false }));
        expect(facade.startChat).toHaveBeenLastCalledWith(expect.not.objectContaining({ liveChatContext: expect.anything() }));
        expect(dispatch.mock.calls.filter(([action]) => action.type === LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE)).toHaveLength(1);
    });

    it("does not start over after a transient lookup failure with a hidden launcher", async () => {
        const { facade, props } = createFacade();
        jest.spyOn(facade, "startChat").mockRejectedValue(new ChatSDKError(ChatSDKErrorName.ConversationDetailsRetrievalFailure, 503));
        jest.spyOn(facade, "getPreChatSurvey").mockResolvedValue("");
        const state = { ...saved, appStates: { ...saved.appStates, hideStartChatButton: true } };

        await initStartChat(facade, jest.fn(), jest.fn(), state, { ...props, controlProps: { hideStartChatButton: true } }, { liveChatContext });

        expect(facade.getPreChatSurvey).not.toHaveBeenCalled();
        expect(facade.startChat).toHaveBeenCalledTimes(1);
    });
});

describe("startChatErrorHandler unit test", () => {
    it("handleStartChatError should log failed event and return if exception is undefined", () => {
        const dispatch = jest.fn();
        const mockFacade = { getChatSDK: jest.fn()};

        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, undefined, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: "Widget load complete with error: undefined"
            })
        }));
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("handleStartChatError should log failed with error event for AuthenticationFailedErrorString", () => {
        const dispatch = jest.fn();
        const mockEx = new Error(WidgetLoadCustomErrorString.AuthenticationFailedErrorString);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: Error: ${WidgetLoadCustomErrorString.AuthenticationFailedErrorString}`
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(3);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE
        }));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_START_CHAT_FAILING
        }));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed with error event for NetworkErrorString", () => {
        const dispatch = jest.fn();
        const mockEx = new Error(WidgetLoadCustomErrorString.NetworkErrorString);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade , {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: Error: ${WidgetLoadCustomErrorString.NetworkErrorString}`
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log complete event for WidgetUseOutsideOperatingHour", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.WidgetUseOutsideOperatingHour);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("INFO", expect.objectContaining({
            Description: `Widget load complete. ${WidgetLoadTelemetryMessage.OOOHMessage}`
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_OUTSIDE_OPERATING_HOURS
        }));
    });

    it("handleStartChatError should log failed with error event for PersistentChatConversationRetrievalFailure for non-400 status", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.PersistentChatConversationRetrievalFailure, 429);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            Description: "Widget load complete with error",
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.PersistentChatConversationRetrievalFailure}`,
                HttpResponseStatusCode: 429
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed event for PersistentChatConversationRetrievalFailure for 400 status", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.PersistentChatConversationRetrievalFailure, 400);
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        const mockFacade = { getChatSDK: jest.fn()};
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.PersistentChatConversationRetrievalFailure}`,
                HttpResponseStatusCode: 400
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed with error event for ConversationInitializationFailure for non-400 status", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ConversationInitializationFailure, 429);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            Description: "Widget load complete with error",
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ConversationInitializationFailure}`,
                HttpResponseStatusCode: 429
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed event for ConversationInitializationFailure for 400 status", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ConversationInitializationFailure, 400);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ConversationInitializationFailure}`,
                HttpResponseStatusCode: 400
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed with error event for ChatTokenRetrievalFailure for non-400 status", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ChatTokenRetrievalFailure, 429);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            Description: "Widget load complete with error",
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ChatTokenRetrievalFailure}`,
                HttpResponseStatusCode: 429
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(3);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE
        }));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed event for ChatTokenRetrievalFailure for 400 status", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ChatTokenRetrievalFailure, 400);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ChatTokenRetrievalFailure}`,
                HttpResponseStatusCode: 400
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed with error event for ChatTokenRetrievalFailure for 401 status", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ChatTokenRetrievalFailure, 401);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ChatTokenRetrievalFailure}`,
                HttpResponseStatusCode: 401
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(3);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed with error event for UninitializedChatSDK", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.UninitializedChatSDK);
        const mockFacade = { getChatSDK: (jest.fn())};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            Description: "Widget load complete with error",
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.UninitializedChatSDK}`
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed with error event for AuthenticatedChatConversationRetrievalFailure", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.AuthenticatedChatConversationRetrievalFailure);
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            Description: "Widget load complete with error",
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.AuthenticatedChatConversationRetrievalFailure}`
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(3);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE
        }));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should log failed with error event for InvalidConversation", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.InvalidConversation);
        const mockFacade = { getChatSDK: ()=>{ return {}; }};
        
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            Description: "Widget load complete with error",
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.InvalidConversation}`
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(19);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE,
            payload: ConversationState.Closed
        }));
    });

    // chat-sdk throws ConversationDetailsRetrievalFailure for a transient lookup failure on restore.
    // The chat can still be active, so the widget must show the error pane and keep the saved chat.
    it("handleStartChatError should keep the saved chat for ConversationDetailsRetrievalFailure", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ConversationDetailsRetrievalFailure, 503);
        const mockFacade = { getChatSDK: ()=> { return {}; }};

        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE,
            payload: ConversationState.Error
        }));
        expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE,
            payload: ConversationState.Closed
        }));
        expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_LIVE_CHAT_CONTEXT,
            payload: undefined
        }));
        // The failure type persists with the widget state, so a reload can restore the saved chat.
        expect(dispatch).toHaveBeenCalledWith({
            type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE,
            payload: StartChatFailureType.ConversationDetailsRetrievalFailure
        });
    });

    it("handleStartChatError should mark ConversationDetailsRetrievalFailure and show Loading when hideErrorUIPane is set", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ConversationDetailsRetrievalFailure, 503);
        const mockFacade = { getChatSDK: ()=> { return {}; }};

        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, { controlProps: { hideErrorUIPane: true } } as ILiveChatWidgetProps, mockEx, false);

        expect(dispatch).toHaveBeenCalledWith({
            type: LiveChatWidgetActionType.SET_START_CHAT_FAILURE_TYPE,
            payload: StartChatFailureType.ConversationDetailsRetrievalFailure
        });
        expect(dispatch).toHaveBeenCalledWith({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE,
            payload: ConversationState.Loading
        });
    });

    it("handleStartChatError should log failed with error event for ClosedConversation", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ClosedConversation);
        const mockFacade = { getChatSDK: ()=> { return {}; }};

        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);


        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            Description: "Widget load complete with error",
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ClosedConversation}`
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(19);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE,
            payload: ConversationState.Closed
        }));
    });

    it("handleStartChatError should log failed event for any other errors", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ScriptLoadFailure, 405);
        const mockFacade = {
            getChatSDK: jest.fn()
        };

        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ScriptLoadFailure}`,
                HttpResponseStatusCode: 405
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should force end chat if isStartChatSuccessful is true", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ScriptLoadFailure, 405);
        const mockSDK = {
            endChat: jest.fn()
        };

        const mockFacade = {
            getChatSDK: () => {
                return mockSDK;
            }
        };

        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        spyOn(TelemetryHelper, "logSDKEvent").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, true);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logSDKEvent).toHaveBeenCalledWith("INFO", expect.objectContaining({
            Event: TelemetryEvent.EndChatSDKCall
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
        expect(mockSDK.endChat).toHaveBeenCalled();
    });

    it("handleStartChatError should include ChatSDKExceptionDetails in telemetry when exceptionDetails are present", () => {
        const dispatch = jest.fn();
        const mockExceptionDetails = {
            response: "TestFailureResponse",
            message: "Test failure message",
            errorObject: "Test error object"
        };
        const mockEx = new ChatSDKError(ChatSDKErrorName.ChatTokenRetrievalFailure, 400);
        // Set the exceptionDetails property on the ChatSDKError
        mockEx.exceptionDetails = mockExceptionDetails;
        
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ChatTokenRetrievalFailure}`,
                HttpResponseStatusCode: 400,
                ChatSDKExceptionDetails: mockExceptionDetails
            })
        }));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });

    it("handleStartChatError should not include ChatSDKExceptionDetails when exceptionDetails are not present", () => {
        const dispatch = jest.fn();
        const mockEx = new ChatSDKError(ChatSDKErrorName.ChatTokenRetrievalFailure, 400);
        // Explicitly ensure exceptionDetails is undefined
        mockEx.exceptionDetails = undefined;
        
        const mockFacade = { getChatSDK: jest.fn()};
        spyOn(BroadcastService, "postMessage").and.callFake(() => false);
        const telemetrySpy = spyOn(TelemetryHelper, "logLoadingEventToAllTelemetry").and.callFake(() => false);
        handleStartChatError(dispatch, mockFacade, {} as ILiveChatWidgetProps, mockEx, false);

        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledTimes(1);
        expect(TelemetryHelper.logLoadingEventToAllTelemetry).toHaveBeenCalledWith("ERROR", expect.objectContaining({
            ExceptionDetails: expect.objectContaining({
                Exception: `Widget load complete with error: ${ChatSDKErrorName.ChatTokenRetrievalFailure}`,
                HttpResponseStatusCode: 400
            })
        }));
        // Verify ChatSDKExceptionDetails is not present
        const callArgs = telemetrySpy.calls.mostRecent().args[1];
        expect(callArgs.ExceptionDetails).not.toHaveProperty("ChatSDKExceptionDetails");
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: LiveChatWidgetActionType.SET_CONVERSATION_STATE
        }));
    });
});