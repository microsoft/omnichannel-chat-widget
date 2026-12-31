/* eslint-disable @typescript-eslint/no-explicit-any */

import "@testing-library/jest-dom";

import { cleanup, waitFor } from "@testing-library/react";
import { initStartChat, prepareStartChat } from "./startChat";

import { BroadcastEvent, TelemetryEvent } from "../../../common/telemetry/TelemetryConstants";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ConversationState } from "../../../contexts/common/ConversationState";
import { FacadeChatSDK } from "../../../common/facades/FacadeChatSDK";
import { LiveChatWidgetActionType } from "../../../contexts/common/LiveChatWidgetActionType";
import { StartChatFailureType } from "../../../contexts/common/StartChatFailureType";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";
import { chatSDKStateCleanUp } from "./endChat";
import { createAdapter } from "./createAdapter";
import { createReducer } from "../../../contexts/createReducer";
import { getStateFromCache } from "../../../common/utils";
import { handleStartChatError } from "./startChatErrorHandler";
import { isCachedChatRestorable } from "./isCachedChatRestorable";
import { updateTelemetryData } from "./updateSessionDataForTelemetry";

jest.mock("../../../plugins/newMessageEventHandler", () => ({
    createOnNewAdapterActivityHandler: jest.fn(() => jest.fn())
}));

jest.mock("./createAdapter", () => ({
    createAdapter: jest.fn()
}));

jest.mock("../../../common/telemetry/TelemetryHelper", () => ({
    TelemetryHelper: {
        logActionEvent: jest.fn(),
        logActionEventToAllTelemetry: jest.fn(),
        logLoadingEvent: jest.fn(),
        logLoadingEventToAllTelemetry: jest.fn(),
        logSDKEvent: jest.fn(),
        logSDKEventToAllTelemetry: jest.fn()
    }
}));

jest.mock("./ActivityStreamHandler", () => ({
    ActivityStreamHandler: {
        cork: jest.fn(),
        uncork: jest.fn()
    }
}));

jest.mock("@microsoft/omnichannel-chat-components", () => ({
    BroadcastService: {
        postMessage: jest.fn()
    }
}));

jest.mock("./setPostChatContextAndLoadSurvey", () => ({
    setPostChatContextAndLoadSurvey: jest.fn()
}));

jest.mock("./updateSessionDataForTelemetry", () => ({
    updateTelemetryData: jest.fn()
}));

// `common/utils` is fully mocked (rather than partially, via requireActual) so this suite does
// not transitively load @microsoft/omnichannel-chat-sdk.
jest.mock("../../../common/utils", () => ({
    createTimer: jest.fn(() => ({ milliSecondsElapsed: 0 })),
    getWidgetCacheIdfromProps: jest.fn((props: any) => props?.controlProps?.widgetInstanceId ?? "test-widget-id"),
    getStateFromCache: jest.fn(() => null),
    getConversationDetailsCall: jest.fn(async () => ({})),
    checkContactIdError: jest.fn(),
    isNullOrEmptyString: jest.fn((value: any) => value === null || value === undefined || value === ""),
    isNullOrUndefined: jest.fn((value: any) => value === null || value === undefined),
    isUndefinedOrEmpty: jest.fn((value: any) => value === undefined || value === null || Object.keys(value).length === 0)
}));

jest.mock("../../../firstresponselatency/FirstMessageTrackerFromBot", () => ({
    createTrackingForFirstMessage: jest.fn()
}));

jest.mock("./startChatErrorHandler", () => ({
    handleStartChatError: jest.fn(),
    logWidgetLoadComplete: jest.fn(),
    logStartChatComplete: jest.fn()
}));

jest.mock("./endChat", () => ({
    chatSDKStateCleanUp: jest.fn()
}));

jest.mock("./liveChatConfigUtils", () => ({
    isPersistentChatEnabled: jest.fn(() => false)
}));

jest.mock("./authHelper", () => ({
    isMidAuthEnabled: jest.fn(() => false)
}));

jest.mock("./reconnectChatHelper", () => ({
    isReconnectEnabled: jest.fn(() => false),
    isPersistentEnabled: jest.fn(() => false),
    handleChatReconnect: jest.fn()
}));

jest.mock("./persistentChatHelper", () => ({
    shouldSetPreChatIfPersistentChat: jest.fn(async (_facadeChatSDK: any, _mode: any, showPrechat: boolean) => showPrechat)
}));

jest.mock("../../../common/telemetry/TelemetryManager", () => ({
    TelemetryManager: { InternalTelemetryData: { lcwRuntimeId: "test-runtime-id" } },
    TelemetryTimers: { WidgetLoadTimer: undefined }
}));

const mockCreateAdapter = createAdapter as jest.MockedFunction<typeof createAdapter>;
const mockTelemetryHelper = TelemetryHelper as jest.Mocked<typeof TelemetryHelper>;
const mockGetStateFromCache = getStateFromCache as jest.MockedFunction<typeof getStateFromCache>;
const mockChatSDKStateCleanUp = chatSDKStateCleanUp as jest.MockedFunction<typeof chatSDKStateCleanUp>;
const mockPostMessage = BroadcastService.postMessage as jest.Mock;
const mockUpdateTelemetryData = updateTelemetryData as jest.MockedFunction<typeof updateTelemetryData>;
const mockHandleStartChatError = handleStartChatError as jest.MockedFunction<typeof handleStartChatError>;

const countRejections = () => mockTelemetryHelper.logActionEvent.mock.calls
    .filter(([, payload]: any) => payload?.Event === TelemetryEvent.ConcurrentStartChatRejected).length;

// Creates a promise whose resolution is controlled by the test, so two invocations can be
// kept in flight at the same time.
const createDeferred = () => {
    let resolve: () => void = () => undefined;
    let reject: (reason?: unknown) => void = () => undefined;
    const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

// Each widget instance owns its own FacadeChatSDK (created once per widget in LiveChatWidget),
// which is what the start chat locks are keyed by.
const createMockFacadeChatSDK = (): jest.Mocked<FacadeChatSDK> => ({
    startChat: jest.fn().mockResolvedValue(undefined),
    getChatToken: jest.fn().mockResolvedValue({ chatId: "chat-id", visitorId: "visitor-id" }),
    getCurrentLiveChatContext: jest.fn().mockResolvedValue({}),
    getChatSDK: jest.fn().mockReturnValue({ requestId: "test-request-id" }),
    getPreChatSurvey: jest.fn().mockResolvedValue("")
} as any);

const createMockProps = (widgetInstanceId?: string): any => ({
    allowSdkChatSupport: false,
    controlProps: widgetInstanceId ? { widgetInstanceId } : {},
    chatConfig: {}
});

describe("startChat - concurrent start chat protection", () => {
    let mockFacadeChatSDK: jest.Mocked<FacadeChatSDK>;
    let mockDispatch: jest.Mock;
    let mockSetAdapter: jest.Mock;
    let mockProps: any;
    let closedState: any;

    beforeEach(() => {
        jest.clearAllMocks();

        mockFacadeChatSDK = createMockFacadeChatSDK();

        mockDispatch = jest.fn();
        mockSetAdapter = jest.fn();

        mockCreateAdapter.mockResolvedValue({ activity$: { subscribe: jest.fn() } } as any);
        mockGetStateFromCache.mockImplementation(() => null);

        mockTelemetryHelper.logActionEvent = jest.fn();
        mockTelemetryHelper.logLoadingEvent = jest.fn();
        mockTelemetryHelper.logLoadingEventToAllTelemetry = jest.fn();
        mockTelemetryHelper.logSDKEvent = jest.fn();

        mockProps = createMockProps();

        closedState = {
            appStates: {
                conversationState: ConversationState.Closed,
                isMinimized: false,
                proactiveChatStates: { proactiveChatEnablePrechat: false }
            },
            domainStates: {
                liveChatConfig: { LiveWSAndLiveChatEngJoin: { msdyn_conversationmode: "Standard" } }
            }
        };
    });

    afterEach(() => {
        cleanup();
    });

    it("should only start one chat when prepareStartChat is called twice concurrently", async () => {
        const deferred = createDeferred();
        mockFacadeChatSDK.startChat.mockReturnValue(deferred.promise);

        const first = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
        const second = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

        deferred.resolve();
        await Promise.all([first, second]);

        expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
        expect(mockTelemetryHelper.logActionEvent).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ Event: TelemetryEvent.ConcurrentStartChatRejected })
        );
    });

    it("should only start one chat when initStartChat is called twice concurrently", async () => {
        const deferred = createDeferred();
        mockFacadeChatSDK.startChat.mockReturnValue(deferred.promise);

        const loadingState = { ...closedState, appStates: { ...closedState.appStates, conversationState: ConversationState.Loading } };

        const first = initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, loadingState, mockProps);
        const second = initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, loadingState, mockProps);

        deferred.resolve();
        await Promise.all([first, second]);

        expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
    });

    it("should release the guard so a subsequent start chat is allowed", async () => {
        await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
        await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

        expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(2);
        expect(mockTelemetryHelper.logActionEvent).not.toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ Event: TelemetryEvent.ConcurrentStartChatRejected })
        );
    });

    it("should not surface the in-flight failure to the dropped concurrent caller and should release the guard", async () => {
        const deferred = createDeferred();
        mockFacadeChatSDK.getPreChatSurvey.mockReturnValue(deferred.promise as any);

        const first = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
        const second = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

        // The dropped caller resolves immediately and never observes the in-flight failure.
        await expect(second).resolves.toBeUndefined();

        deferred.reject(new Error("prechat survey failed"));
        await expect(first).rejects.toThrow("prechat survey failed");

        // Guard must be released even when the in-flight operation failed.
        mockFacadeChatSDK.getPreChatSurvey.mockResolvedValue("");
        await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
        expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
    });

    it("should report the widget cache id of the dropped caller in telemetry", async () => {
        const deferred = createDeferred();
        mockFacadeChatSDK.startChat.mockReturnValue(deferred.promise);
        const props = createMockProps("widget-instance-a");

        const first = prepareStartChat(props, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
        const second = prepareStartChat(props, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

        deferred.resolve();
        await Promise.all([first, second]);

        expect(mockTelemetryHelper.logActionEvent).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                Event: TelemetryEvent.ConcurrentStartChatRejected,
                CustomProperties: { WidgetCacheId: "widget-instance-a" }
            })
        );
    });

    describe("multiple widget instances", () => {
        it("should allow two distinct widget instances to run prepareStartChat concurrently", async () => {
            const facadeA = createMockFacadeChatSDK();
            const facadeB = createMockFacadeChatSDK();
            const propsA = createMockProps("widget-instance-a");
            const propsB = createMockProps("widget-instance-b");

            const deferredA = createDeferred();
            const deferredB = createDeferred();
            facadeA.startChat.mockReturnValue(deferredA.promise);
            facadeB.startChat.mockReturnValue(deferredB.promise);

            // Both widgets start while the other is still in flight.
            const first = prepareStartChat(propsA, facadeA, closedState, mockDispatch, mockSetAdapter);
            const second = prepareStartChat(propsB, facadeB, closedState, mockDispatch, mockSetAdapter);

            deferredA.resolve();
            deferredB.resolve();
            await Promise.all([first, second]);

            // Neither instance may be treated as a duplicate of the other.
            expect(facadeA.startChat).toHaveBeenCalledTimes(1);
            expect(facadeB.startChat).toHaveBeenCalledTimes(1);
            expect(mockTelemetryHelper.logActionEvent).not.toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ Event: TelemetryEvent.ConcurrentStartChatRejected })
            );
        });

        it("should allow two distinct widget instances to run initStartChat concurrently", async () => {
            const facadeA = createMockFacadeChatSDK();
            const facadeB = createMockFacadeChatSDK();
            const loadingState = { ...closedState, appStates: { ...closedState.appStates, conversationState: ConversationState.Loading } };

            const deferredA = createDeferred();
            const deferredB = createDeferred();
            facadeA.startChat.mockReturnValue(deferredA.promise);
            facadeB.startChat.mockReturnValue(deferredB.promise);

            const first = initStartChat(facadeA, mockDispatch, mockSetAdapter, loadingState, createMockProps("widget-instance-a"));
            const second = initStartChat(facadeB, mockDispatch, mockSetAdapter, loadingState, createMockProps("widget-instance-b"));

            deferredA.resolve();
            deferredB.resolve();
            await Promise.all([first, second]);

            expect(facadeA.startChat).toHaveBeenCalledTimes(1);
            expect(facadeB.startChat).toHaveBeenCalledTimes(1);
            expect(mockTelemetryHelper.logActionEvent).not.toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ Event: TelemetryEvent.ConcurrentStartChatRejected })
            );
        });

        it("should still drop a duplicate call for one widget instance while a different instance is in flight", async () => {
            const facadeA = createMockFacadeChatSDK();
            const facadeB = createMockFacadeChatSDK();
            const propsA = createMockProps("widget-instance-a");
            const propsB = createMockProps("widget-instance-b");

            const deferredA = createDeferred();
            const deferredB = createDeferred();
            facadeA.startChat.mockReturnValue(deferredA.promise);
            facadeB.startChat.mockReturnValue(deferredB.promise);

            const firstA = prepareStartChat(propsA, facadeA, closedState, mockDispatch, mockSetAdapter);
            const duplicateA = prepareStartChat(propsA, facadeA, closedState, mockDispatch, mockSetAdapter);
            const firstB = prepareStartChat(propsB, facadeB, closedState, mockDispatch, mockSetAdapter);

            deferredA.resolve();
            deferredB.resolve();
            await Promise.all([firstA, duplicateA, firstB]);

            expect(facadeA.startChat).toHaveBeenCalledTimes(1);
            expect(facadeB.startChat).toHaveBeenCalledTimes(1);

            const rejections = mockTelemetryHelper.logActionEvent.mock.calls
                .filter(([, payload]: any) => payload?.Event === TelemetryEvent.ConcurrentStartChatRejected);
            expect(rejections).toHaveLength(1);
            expect(rejections[0][1]).toEqual(
                expect.objectContaining({ CustomProperties: { WidgetCacheId: "widget-instance-a" } })
            );
        });

        it("should release each widget instance guard independently", async () => {
            const facadeA = createMockFacadeChatSDK();
            const facadeB = createMockFacadeChatSDK();

            await prepareStartChat(createMockProps("widget-instance-a"), facadeA, closedState, mockDispatch, mockSetAdapter);
            await prepareStartChat(createMockProps("widget-instance-b"), facadeB, closedState, mockDispatch, mockSetAdapter);
            await prepareStartChat(createMockProps("widget-instance-a"), facadeA, closedState, mockDispatch, mockSetAdapter);

            expect(facadeA.startChat).toHaveBeenCalledTimes(2);
            expect(facadeB.startChat).toHaveBeenCalledTimes(1);
            expect(mockTelemetryHelper.logActionEvent).not.toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ Event: TelemetryEvent.ConcurrentStartChatRejected })
            );
        });
    });

    // Now that per-instance guards let two widgets run at the same time, any start-chat state kept
    // at module scope would be overwritten by whichever widget ran last. These tests pin the
    // custom context to the widget that owns it.
    describe("custom context isolation across concurrent widget instances", () => {
        it("should start each widget with the custom context from its own state", async () => {
            const facadeA = createMockFacadeChatSDK();
            const facadeB = createMockFacadeChatSDK();

            const stateWithCustomContext = (value: string) => ({
                ...closedState,
                appStates: { ...closedState.appStates, conversationState: ConversationState.Loading },
                domainStates: { ...closedState.domainStates, customContext: { widget: { value } } }
            });

            const deferredA = createDeferred();
            const deferredB = createDeferred();
            facadeA.startChat.mockReturnValue(deferredA.promise);
            facadeB.startChat.mockReturnValue(deferredB.promise);

            const first = initStartChat(facadeA, mockDispatch, mockSetAdapter, stateWithCustomContext("A"), createMockProps("widget-instance-a"));
            const second = initStartChat(facadeB, mockDispatch, mockSetAdapter, stateWithCustomContext("B"), createMockProps("widget-instance-b"));

            deferredA.resolve();
            deferredB.resolve();
            await Promise.all([first, second]);

            expect(facadeA.startChat).toHaveBeenCalledWith(
                expect.objectContaining({ customContext: { widget: { value: "A" } } })
            );
            expect(facadeB.startChat).toHaveBeenCalledWith(
                expect.objectContaining({ customContext: { widget: { value: "B" } } })
            );
        });

        it("should start each widget with the persisted custom context for its own widget cache id", async () => {
            const facadeA = createMockFacadeChatSDK();
            const facadeB = createMockFacadeChatSDK();

            mockGetStateFromCache.mockImplementation((widgetCacheId: string) => ({
                domainStates: { customContext: { cached: { value: widgetCacheId } } }
            }));

            const loadingState = { ...closedState, appStates: { ...closedState.appStates, conversationState: ConversationState.Loading } };

            const deferredA = createDeferred();
            const deferredB = createDeferred();
            facadeA.startChat.mockReturnValue(deferredA.promise);
            facadeB.startChat.mockReturnValue(deferredB.promise);

            const first = initStartChat(facadeA, mockDispatch, mockSetAdapter, loadingState, createMockProps("widget-instance-a"));
            const second = initStartChat(facadeB, mockDispatch, mockSetAdapter, loadingState, createMockProps("widget-instance-b"));

            deferredA.resolve();
            deferredB.resolve();
            await Promise.all([first, second]);

            expect(facadeA.startChat).toHaveBeenCalledWith(
                expect.objectContaining({ customContext: { cached: { value: "widget-instance-a" } } })
            );
            expect(facadeB.startChat).toHaveBeenCalledWith(
                expect.objectContaining({ customContext: { cached: { value: "widget-instance-b" } } })
            );
        });
    });

    // The duplicate conversations are not only caused by a double click: any two start chat entry
    // points that overlap for the same widget (chat button, BroadcastEvent.StartChat from the host,
    // proactive chat, pre-chat submit, reconnect) can race.
    describe("start chat entry points other than a double click", () => {
        it("should drop a BroadcastEvent.StartChat start that races a chat button start", async () => {
            const deferred = createDeferred();
            mockFacadeChatSDK.startChat.mockReturnValue(deferred.promise);

            // The chat button passes the render state; the BroadcastEvent.StartChat subscriber passes
            // a separate in-memory snapshot. Both still read Closed and share the widget's FacadeChatSDK.
            const renderState = closedState;
            const inMemoryState = { ...closedState, appStates: { ...closedState.appStates } };

            const fromButton = prepareStartChat(mockProps, mockFacadeChatSDK, renderState, mockDispatch, mockSetAdapter);
            const fromBroadcast = prepareStartChat(mockProps, mockFacadeChatSDK, inMemoryState, mockDispatch, mockSetAdapter);

            deferred.resolve();
            await Promise.all([fromButton, fromBroadcast]);

            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
            expect(countRejections()).toBe(1);
        });

        it("should allow a sequential retry after a failed start chat", async () => {
            mockFacadeChatSDK.startChat.mockRejectedValueOnce(new Error("start chat failed"));

            await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
            await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(2);
            expect(countRejections()).toBe(0);
        });

        it("should drop prepareStartChat while an initStartChat for the same widget is in flight, before any side effects", async () => {
            const deferred = createDeferred();
            mockFacadeChatSDK.startChat.mockReturnValue(deferred.promise);
            const prechatState = { ...closedState, appStates: { ...closedState.appStates, conversationState: ConversationState.Prechat } };

            // Pre-chat submit (or reconnect, or the hideStartChatButton bootstrap) calls initStartChat directly.
            const fromPrechatSubmit = initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, prechatState, mockProps);
            mockDispatch.mockClear();
            mockPostMessage.mockClear();

            const fromButton = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
            await fromButton;

            // The dropped call must not show Loading or maximize the widget.
            expect(mockFacadeChatSDK.getPreChatSurvey).not.toHaveBeenCalled();
            expect(mockDispatch).not.toHaveBeenCalledWith(
                expect.objectContaining({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Loading })
            );
            expect(mockPostMessage).not.toHaveBeenCalledWith(
                expect.objectContaining({ eventName: BroadcastEvent.MaximizeChat })
            );
            expect(countRejections()).toBe(1);

            deferred.resolve();
            await fromPrechatSubmit;
            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
        });

        it("blocks competing starts throughout the hidden launcher's expired-chat fallback", async () => {
            const lookupStarted = createDeferred();
            const finishLookup = createDeferred();
            const hiddenState = { ...closedState, appStates: { ...closedState.appStates, hideStartChatButton: true } };
            const liveChatContext = { requestId: "expired", chatToken: { chatId: "old-chat" } };
            mockFacadeChatSDK.startChat.mockRejectedValueOnce(new Error("InvalidConversation"));
            mockHandleStartChatError.mockReturnValueOnce(ConversationState.Closed);
            mockFacadeChatSDK.getPreChatSurvey.mockImplementationOnce(async () => {
                lookupStarted.resolve();
                await finishLookup.promise;
                return "";
            });

            const restore = initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, hiddenState, mockProps, { liveChatContext });
            await lookupStarted.promise;
            await prepareStartChat(mockProps, mockFacadeChatSDK, hiddenState, mockDispatch, mockSetAdapter);
            const competingStart = await initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, hiddenState, mockProps);
            finishLookup.resolve();

            await expect(restore).resolves.toBe(true);
            expect(mockFacadeChatSDK.getPreChatSurvey).toHaveBeenCalledTimes(1);
            expect(competingStart).toBe(false);
            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(2);
            expect(mockFacadeChatSDK.startChat).toHaveBeenLastCalledWith(expect.not.objectContaining({ liveChatContext }));
            expect(countRejections()).toBe(2);
        });

        it("should still let prepareStartChat run its own nested initStartChat", async () => {
            await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
            expect(countRejections()).toBe(0);
        });

        it("should drop a re-entrant call made from the synchronous preamble of an in-flight start", async () => {
            let reentrant: Promise<void> | undefined;
            // initStartChat runs chatSDKStateCleanUp synchronously, before its first await, when the
            // conversation is Closed. Re-enter from there to prove the lock is claimed up front.
            mockChatSDKStateCleanUp.mockImplementationOnce(() => {
                reentrant = initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps);
            });

            await initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps);
            await reentrant;

            expect(reentrant).toBeDefined();
            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
            expect(countRejections()).toBe(1);
        });
    });

    // updateTelemetryData waits on getConversationDetails, which retries 404s until the live work
    // item exists (several seconds). A customer whose chat is ended at once (for example by a bot)
    // and who clicks the chat button again must get a new chat, not a silently dropped click.
    describe("post-start telemetry", () => {
        const waitForStartChatToSettle = () => new Promise((resolve) => setTimeout(resolve, 0));

        afterEach(() => {
            mockUpdateTelemetryData.mockReset();
        });

        it("should not hold the start chat lock while post-start telemetry is pending", async () => {
            const telemetry = createDeferred();
            mockUpdateTelemetryData.mockReturnValue(telemetry.promise);

            const first = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
            await waitForStartChatToSettle();

            expect(mockDispatch).toHaveBeenCalledWith(
                expect.objectContaining({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Active })
            );
            expect(mockUpdateTelemetryData).toHaveBeenCalledTimes(1);

            // The chat ends and the customer clicks the chat button again before telemetry settles.
            await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(2);
            expect(countRejections()).toBe(0);

            telemetry.resolve();
            await first;
        });

        it("should still drop a concurrent start while startChat is in flight and telemetry is pending", async () => {
            const telemetry = createDeferred();
            mockUpdateTelemetryData.mockReturnValue(telemetry.promise);
            const startChat = createDeferred();
            mockFacadeChatSDK.startChat.mockReturnValue(startChat.promise);

            const first = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
            const second = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

            startChat.resolve();
            await second;
            await waitForStartChatToSettle();

            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
            expect(countRejections()).toBe(1);

            telemetry.resolve();
            await first;
        });

        it("should resolve initStartChat with the chat Active without waiting for post-start telemetry", async () => {
            mockUpdateTelemetryData.mockReturnValue(new Promise<void>(() => undefined));

            await initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps);

            expect(mockDispatch).toHaveBeenCalledWith(
                expect.objectContaining({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Active })
            );
            expect(mockHandleStartChatError).not.toHaveBeenCalled();
        });
    });

    // Callers such as the chat reconnect flow use this result, because the in-memory conversation state
    // can still read Loading when initStartChat resolves.
    describe("initStartChat result", () => {
        it("should resolve to true once the chat is Active", async () => {
            await expect(initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps)).resolves.toBe(true);
        });

        it("should resolve to true once a chat restored from the persisted state is Active", async () => {
            const persistedState = { ...closedState, appStates: { ...closedState.appStates, conversationState: ConversationState.Active } };

            await expect(initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps, {}, persistedState)).resolves.toBe(true);
            expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: LiveChatWidgetActionType.SET_WIDGET_STATE, payload: persistedState }));
        });

        it("should resolve to false when the start chat fails", async () => {
            mockFacadeChatSDK.startChat.mockRejectedValueOnce(new Error("start chat failed"));

            await expect(initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps)).resolves.toBe(false);
            expect(mockHandleStartChatError).toHaveBeenCalledTimes(1);
        });

        it("should resolve to false for a dropped concurrent call", async () => {
            const startChat = createDeferred();
            mockFacadeChatSDK.startChat.mockReturnValue(startChat.promise);

            const first = initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps);
            await expect(initStartChat(mockFacadeChatSDK, mockDispatch, mockSetAdapter, closedState, mockProps)).resolves.toBe(false);

            startChat.resolve();
            await expect(first).resolves.toBe(true);
        });
    });

    // A restore that failed on the conversation details lookup persists Error plus the failure type. The
    // conversation can still be live, so the next load must try to reconnect to it instead of starting a new chat.
    describe("restore after a conversation details lookup failure", () => {
        const liveChatContext = { requestId: "request-id", chatToken: { chatId: "chat-id" } };
        const cachedState = (conversationState: ConversationState, startChatFailureType: StartChatFailureType) => ({
            ...closedState,
            appStates: { ...closedState.appStates, conversationState },
            domainStates: { ...closedState.domainStates, liveChatContext, startChatFailureType }
        });

        it("should reconnect to the cached chat", async () => {
            mockGetStateFromCache.mockImplementation(() => cachedState(ConversationState.Error, StartChatFailureType.ConversationDetailsRetrievalFailure));

            await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledTimes(1);
            expect(mockFacadeChatSDK.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        });

        it("keeps a retry from another tab restorable until the adapter is ready", async () => {
            const failed = cachedState(ConversationState.Error, StartChatFailureType.ConversationDetailsRetrievalFailure);
            failed.appStates.isUserAuthenticated = true;
            mockGetStateFromCache.mockReturnValue(failed);
            const reducer = createReducer();
            let local = closedState;
            mockDispatch.mockImplementation(action => { local = reducer(local, action); });
            const adapter = createDeferred();
            mockCreateAdapter.mockImplementationOnce(async () => {
                await adapter.promise;
                return { activity$: { subscribe: jest.fn() } };
            });
            const retry = prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);
            await waitFor(() => expect(mockCreateAdapter).toHaveBeenCalled());
            const pending = local;
            adapter.resolve();
            await retry;

            expect(isCachedChatRestorable(pending)).toBe(true);
            expect(pending.domainStates.liveChatContext).toEqual(liveChatContext);
            expect(pending.appStates.isUserAuthenticated).toBe(true);
            expect(local.appStates.conversationState).toBe(ConversationState.Active);
            expect(local.domainStates.startChatFailureType).toBe(StartChatFailureType.Generic);
        });

        // initStartChat replays the persisted state after the success dispatches, so replaying the cached
        // failure would show the error pane over a chat that reconnected.
        it("should end Active without the cached failure after the reconnect succeeds", async () => {
            const currentToken = { chatId: "chat-id", visitorId: "visitor-id" };
            mockFacadeChatSDK.getChatToken.mockResolvedValue(currentToken);
            const failedState = cachedState(ConversationState.Error, StartChatFailureType.ConversationDetailsRetrievalFailure);
            mockGetStateFromCache.mockImplementation(() => ({ ...failedState, appStates: { ...failedState.appStates, startChatFailed: true } }));

            await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

            const replayed = mockDispatch.mock.calls.map(([action]) => action).filter(action => action.type === LiveChatWidgetActionType.SET_WIDGET_STATE);
            expect(replayed).toHaveLength(1);
            expect(replayed[0].payload.appStates.conversationState).toBe(ConversationState.Active);
            expect(replayed[0].payload.appStates.startChatFailed).toBe(false);
            expect(replayed[0].payload.domainStates.startChatFailureType).toBe(StartChatFailureType.Generic);
            expect(replayed[0].payload.domainStates.chatToken).toEqual(currentToken);
            expect(replayed[0].payload.domainStates.liveChatContext).toBe(liveChatContext);
        });

        it("should not reconnect to a cached chat that failed for another reason", async () => {
            mockGetStateFromCache.mockImplementation(() => cachedState(ConversationState.Error, StartChatFailureType.Generic));

            await prepareStartChat(mockProps, mockFacadeChatSDK, closedState, mockDispatch, mockSetAdapter);

            expect(mockFacadeChatSDK.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        });
    });
});
