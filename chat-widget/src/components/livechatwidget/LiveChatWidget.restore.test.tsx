import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { ChatSDKError, ChatSDKErrorName, OmnichannelChatSDK } from "@microsoft/omnichannel-chat-sdk";
import { Constants, ConversationMode, E2VVOptions, LiveWorkItemState, ParticipantType, StorageType, WidgetLoadCustomErrorString } from "../../common/Constants";
import { BroadcastEvent } from "../../common/telemetry/TelemetryConstants";
import { FacadeChatSDK } from "../../common/facades/FacadeChatSDK";
import { TelemetryManager } from "../../common/telemetry/TelemetryManager";
import { defaultInternalTelemetryData } from "../../common/telemetry/defaultConfigs/defaultTelemetryInternalData";
import { defaultClientDataStoreProvider } from "../../common/storage/default/defaultClientDataStoreProvider";
import { defaultCacheManager, registerBroadcastServiceForStorage } from "../../common/storage/default/defaultCacheManager";
import { chatKeys } from "../../common/storage/default/chatKeys";
import { ChatCacheBusyError, getWidgetCacheIdfromProps, getWidgetEndChatEventName } from "../../common/utils";
import { ConversationState } from "../../contexts/common/ConversationState";
import { getLiveChatWidgetContextInitialState } from "../../contexts/common/LiveChatWidgetContextInitialState";
import LiveChatWidget from "./LiveChatWidget";

jest.mock("@microsoft/omnichannel-chat-sdk", () => ({
    OmnichannelChatSDK: jest.fn(), ChatSDKError: class extends Error {}, uuidv4: () => "fresh",
    ChatSDKErrorName: { InvalidConversation: "InvalidConversation", ClosedConversation: "ClosedConversation" }
}));
jest.mock("@microsoft/omnichannel-chat-components", () => Object.create(jest.requireActual("@microsoft/omnichannel-chat-components"), {
    ChatButton: { value: ({ controlProps }: { controlProps: { onClick: () => void } }) => <button onClick={controlProps.onClick}>Start</button> },
    Header: { value: ({ controlProps }: { controlProps: { onMinimizeClick: () => void } }) => <button onClick={controlProps.onMinimizeClick}>Minimize</button> },
    PreChatSurveyPane: { value: ({ controlProps }: { controlProps: { onSubmit: (values: []) => void } }) => <button onClick={() => controlProps.onSubmit([])}>Submit</button> }
}));
jest.mock("botframework-webchat", () => ({ Components: { Composer: ({ children }: React.PropsWithChildren) => children } }));
jest.mock("./common/initWebChatComposer", () => ({ initWebChatComposer: jest.fn() }));
jest.mock("./common/ChatAdapterShim", () => ({
    ChatAdapterShim: jest.fn((chatAdapter = {}) => ({ chatAdapter, addSubscriber: jest.fn() }))
}));
jest.mock("./common/setPostChatContextAndLoadSurvey", () => ({ setPostChatContextAndLoadSurvey: jest.fn() }));
jest.mock("./common/registerTelemetryLoggers", () => ({ registerTelemetryLoggers: jest.fn() }));
jest.mock("./common/createInternetConnectionChangeHandler", () => ({ createInternetConnectionChangeHandler: jest.fn() }));
jest.mock("../../common/telemetry/TelemetryHelper");
jest.mock("../../firstresponselatency/FirstMessageTrackerFromBot");

const liveChatContext = { requestId: "saved", chatToken: { chatId: "chat" } };

function setup(outsideOperatingHours: boolean, conversationState: ConversationState, context?: typeof liveChatContext,
    { popoutReconnectId, autoReconnect = false, signedOut = false, useSessionStorage = false, widgetId = "widget" }:
    { popoutReconnectId?: string; autoReconnect?: boolean; signedOut?: boolean; useSessionStorage?: boolean; widgetId?: string } = {}) {
    const config = { orgId: "org", orgUrl: "https://org.example", widgetId };
    const sdk = Object.assign(new OmnichannelChatSDK(config), {
        omnichannelConfig: config,
        getConversationDetails: jest.fn(),
        getChatReconnectContext: jest.fn(),
        getPreChatSurvey: jest.fn(),
        startChat: jest.fn(() => new Promise<void>(() => undefined)),
        endChat: jest.fn(),
        getCurrentLiveChatContext: jest.fn(),
        getChatToken: jest.fn(),
        createChatAdapter: jest.fn(() => new Promise(() => undefined)),
        onNewMessage: jest.fn(),
        onAgentEndSession: jest.fn()
    });
    const props = {
        chatSDK: sdk,
        useSessionStorage,
        getAuthToken: async () => null,
        chatConfig: {
            ChatWidgetLanguage: {}, DataMaskingInfo: {}, LiveChatConfigAuthSettings: signedOut ? { msdyn_javascriptclientfunction: "getAuthToken" } : {},
            LiveChatVersion: 2, allowedFileExtensions: "", maxUploadFileSize: "",
            LiveWSAndLiveChatEngJoin: {
                OutOfOperatingHours: String(outsideOperatingHours),
                msdyn_callingoptions: E2VVOptions.NoCalling,
                msdyn_authenticatedsigninoptional: String(signedOut),
                msdyn_enablechatreconnect: String(autoReconnect)
            }
        },
        controlProps: { skipBroadcastChannelInit: true, hideStartChatButton: !!popoutReconnectId || autoReconnect, hideReconnectChatPane: autoReconnect,
            hideHeader: true, hideLoadingPane: true, hideWebChatContainer: true },
        telemetryConfig: { chatWidgetVersion: "test", chatComponentVersion: "test", OCChatSDKVersion: "test" }
    };
    const key = getWidgetCacheIdfromProps(props);
    const saved = getLiveChatWidgetContextInitialState(props);
    saved.appStates.conversationState = conversationState;
    saved.appStates.hideStartChatButton = props.controlProps.hideStartChatButton;
    saved.appStates.reconnectId = popoutReconnectId;
    saved.appStates.isUserAuthenticated = signedOut;
    saved.domainStates.liveChatContext = context;
    saved.domainStates.telemetryInternalData = { orgId: config.orgId, widgetId: config.widgetId };
    saved.appStates.unreadMessageCount = 3;
    defaultClientDataStoreProvider(30, useSessionStorage ? StorageType.sessionStorage : StorageType.localStorage).setData(key, JSON.stringify(saved));
    // Deliver broadcasts synchronously through the normal storage subscription.
    const post = jest.spyOn(BroadcastService, "postMessage").mockImplementation(message => BroadcastService.getAnyMessage().next(message));
    return { sdk, props, key, post, read: () => getLiveChatWidgetContextInitialState(props) };
}

// Pause after the cache read, not when the writer first announces itself.
function pauseCacheWrite(key: string, pause: (this: Storage, name: string, value: string) => void) {
    const write = Storage.prototype.setItem;
    const spy = jest.spyOn(Storage.prototype, "setItem");
    spy.mockImplementation(function (this: Storage, name, value) {
        if (name !== key && !name.startsWith(`${key}:generation:`)) {
            return write.call(this, name, value);
        }
        spy.mockImplementation(write);
        pause.call(this, name, value);
    });
    return spy;
}

describe("cached chat restore on reload", () => {
    const originalTelemetry = TelemetryManager.InternalTelemetryData;
    afterEach(() => {
        TelemetryManager.InternalTelemetryData = originalTelemetry;
        jest.restoreAllMocks();
        localStorage.clear();
        sessionStorage.clear();
    });

    it.each([
        { outsideHours: false, popoutReconnectId: undefined },
        { outsideHours: true, popoutReconnectId: undefined },
        { outsideHours: true, popoutReconnectId: "reconnect" }
    ])("retries the saved chat after a reload during lookup (%j)", async ({ outsideHours, popoutReconnectId }) => {
        const { sdk, props, read } = setup(outsideHours, ConversationState.Active, liveChatContext, { popoutReconnectId });
        sdk.getConversationDetails.mockReturnValueOnce(new Promise(() => undefined))
            .mockResolvedValueOnce({ state: LiveWorkItemState.Active });
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext }));
        first.unmount();

        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(2);
        const params = popoutReconnectId ? { reconnectId: popoutReconnectId } : { liveChatContext };
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining(params));
        expect(read().appStates.conversationState).toBe(ConversationState.Active);
    });

    it.each([undefined, "previous"])("retries an after-hours popout when reconnect supplies a new ID during restore (%#)", async savedId => {
        const { sdk, props, read } = setup(true, ConversationState.Active, liveChatContext, { popoutReconnectId: savedId, autoReconnect: true });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockResolvedValueOnce({ reconnectId: "current" }).mockResolvedValueOnce({});
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "current" })));
        first.unmount();

        expect(read().appStates.reconnectId).toBe("current");
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(2);
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ reconnectId: "current" }));
    });

    it.each([
        { legacyRoot: false, replace: false }, { legacyRoot: true, replace: false }, { legacyRoot: true, replace: true }
    ])("keeps the latest chat after a reconnect-only ID refresh (%j)", async ({ legacyRoot, replace }) => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, undefined, {
            widgetId: `refresh-id-${legacyRoot}-${replace}`, popoutReconnectId: "previous", autoReconnect: true
        });
        let finish!: () => void;
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockResolvedValue({ reconnectId: "current" });
        sdk.startChat.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
        sdk.createChatAdapter.mockResolvedValue({});
        sdk.getChatToken.mockResolvedValue(liveChatContext.chatToken);
        sdk.getCurrentLiveChatContext.mockResolvedValue(liveChatContext);
        await act(async () => { render(<LiveChatWidget {...props} />, { legacyRoot }); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "current" }));
        expect(read().appStates.reconnectId).toBe("current");
        const replacement = read();
        if (replace) {
            replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
            registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: replacement });
        }
        await act(async () => { finish(); });
        if (replace) {
            expect(sdk.getCurrentLiveChatContext).not.toHaveBeenCalled();
        } else {
            expect(sdk.getCurrentLiveChatContext).toHaveBeenCalled();
        }
        expect(sdk.endChat).toHaveBeenCalledTimes(replace ? 1 : 0);
        expect(read().domainStates.liveChatContext).toEqual(replace ? replacement.domainStates.liveChatContext : liveChatContext);
        expect(read().appStates.reconnectId).toBe("current");
    });

    it("rejects both reconnect IDs after sign-out during a reconnect-only restore", async () => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Active, undefined, {
            popoutReconnectId: "previous", autoReconnect: true, signedOut: true
        });
        const previous = read();
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockResolvedValue({ reconnectId: "current" });
        await act(async () => { render(<LiveChatWidget {...props} />, { legacyRoot: true }); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ wasAuthenticated: true }));
        const refreshed = post.mock.calls.map(([event]) => event).find(event =>
            event.eventName === key && event.payload?.appStates.reconnectId === "current")?.payload;
        expect(refreshed?.appStates.conversationState).toBe(ConversationState.Active);
        expect(read().appStates.reconnectId).toBeUndefined();
        for (const payload of [previous, refreshed]) {
            act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload }));
            expect(read().appStates.reconnectId).toBeUndefined();
        }
    });

    it("persists custom context and minimize updates during a pending lookup", async () => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext);
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalled());
        const customContext = { contextVariables: { topic: "order" } };
        act(() => {
            BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: customContext });
            BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } });
        });
        expect(read().domainStates.customContext).toEqual(customContext);
        expect(read().appStates).toMatchObject({ conversationState: ConversationState.Active, isMinimized: true });
    });

    it.each([
        { supplied: false, replace: false }, { supplied: false, replace: true },
        { supplied: true, replace: false }, { supplied: true, replace: true }
    ])("persists pending reconnect edits after another tab adds a token (%j)", async ({ supplied, replace }) => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, undefined, {
            widgetId: `enriched-edit-${supplied}-${replace}`, popoutReconnectId: "R"
        });
        const widgetProps = { ...props, contextDataStore: supplied ? defaultClientDataStoreProvider(30) : undefined };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        const widget = render(<LiveChatWidget {...widgetProps} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "R" })));
        const other = read();
        other.domainStates.chatToken = liveChatContext.chatToken;
        if (replace) {
            other.domainStates.liveChatContext = { requestId: "other", chatToken: { chatId: "other-token" } };
            other.domainStates.chatToken = other.domainStates.liveChatContext.chatToken;
        }
        if (widgetProps.contextDataStore) {
            widgetProps.contextDataStore.setData(key, JSON.stringify(other));
        } else {
            registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: other });
        }
        const customContext = { contextVariables: { topic: "order" } };
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: customContext }));
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        const verify = () => {
            const current = read();
            expect(current.domainStates.customContext).toEqual(replace ? other.domainStates.customContext : customContext);
            expect(current.appStates.isMinimized).toBe(replace ? other.appStates.isMinimized : true);
            expect(current.domainStates.chatToken).toEqual(other.domainStates.chatToken);
            expect(current.domainStates.liveChatContext).toEqual(other.domainStates.liveChatContext);
        };
        verify();
        widget.unmount();
        sdk.startChat.mockClear();
        await act(async () => { render(<LiveChatWidget {...widgetProps} />); });
        expect(sdk.startChat).toHaveBeenCalledTimes(1);
        expect(sdk.getConversationDetails).toHaveBeenLastCalledWith(replace ? { liveChatContext: other.domainStates.liveChatContext } : {});
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "R" }));
        verify();
    });

    it.each([false, true].flatMap(supplied =>
        ["token", "token with edit", "replacement", "replacement with edit", "new token after edit"].map(phase => ({ supplied, phase }))
    ))("cleans up only the failed reconnect after enrichment ($supplied, $phase)", async ({ supplied, phase }) => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, undefined, {
            widgetId: `cleanup-${supplied}-${phase}`, popoutReconnectId: "R"
        });
        const widgetProps = { ...props, contextDataStore: supplied ? defaultClientDataStoreProvider(30) : undefined };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        const widget = render(<LiveChatWidget {...widgetProps} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "R" })));
        const other = read();
        const replacement = phase.startsWith("replacement");
        other.domainStates.chatToken = liveChatContext.chatToken;
        if (replacement) {
            other.domainStates.liveChatContext = liveChatContext;
        }
        const save = () => {
            if (widgetProps.contextDataStore) {
                widgetProps.contextDataStore.setData(key, JSON.stringify(other));
            } else {
                registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: other });
            }
        };
        save();
        if (phase.endsWith("edit")) {
            act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        }
        const changedToken = phase === "new token after edit";
        if (changedToken) {
            expect(read().domainStates.chatToken).toEqual(liveChatContext.chatToken);
            other.domainStates.chatToken = { chatId: "other" };
            save();
        }
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.RaiseErrorEvent }));
        widget.unmount();
        const current = read();
        expect(current.appStates.reconnectId).toBe(replacement || changedToken ? "R" : undefined);
        expect(current.domainStates.chatToken).toEqual(replacement || changedToken ? other.domainStates.chatToken : undefined);
        sdk.getConversationDetails.mockClear();
        sdk.startChat.mockClear();
        await act(async () => { render(<LiveChatWidget {...widgetProps} />); });
        if (replacement || changedToken) {
            expect(sdk.getConversationDetails).toHaveBeenCalledWith(replacement ? { liveChatContext } : {});
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "R" }));
        } else {
            expect(sdk.getConversationDetails).not.toHaveBeenCalled();
            expect(sdk.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "R" }));
        }
    });

    it.each([false, true])("checks the request before accepting a reconnect edit with a matching token (replacement: %s)", replace => {
        const { key, read } = setup(false, ConversationState.Active, undefined, { widgetId: `enriched-request-${replace}`, popoutReconnectId: "R" });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const prior = read();
        const enriched = read();
        enriched.domainStates.chatToken = liveChatContext.chatToken;
        if (replace) {
            enriched.domainStates.liveChatContext = { ...liveChatContext, requestId: "other" };
        }
        save({ eventName: key, payload: enriched });
        const edit = read();
        edit.domainStates.liveChatContext = liveChatContext;
        edit.appStates.isMinimized = true;
        save({ eventName: key, payload: edit, previousChatId: chatKeys(prior)[0] });
        expect(read().domainStates.liveChatContext).toEqual(replace ? enriched.domainStates.liveChatContext : liveChatContext);
        expect(read().appStates.isMinimized).toBe(replace ? enriched.appStates.isMinimized : true);
    });

    it("keeps the enriched token when quota forces a legacy reconnect edit", () => {
        const { key, read } = setup(false, ConversationState.Active, undefined, { widgetId: "legacy-edit", popoutReconnectId: "R" });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const edit = read();
        const enriched = read();
        enriched.domainStates.chatToken = liveChatContext.chatToken;
        defaultClientDataStoreProvider(30).setData(key, JSON.stringify(enriched));
        const write = Storage.prototype.setItem;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (name.startsWith(`${key}:generation:`)) {
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        edit.appStates.isMinimized = true;
        save({ eventName: key, payload: edit, previousChatId: chatKeys(edit)[0] });
        expect(read().appStates.isMinimized).toBe(true);
        expect(read().domainStates.chatToken).toEqual(liveChatContext.chatToken);
    });

    it.each(["envelope", "legacy data", "checkpoint"])("restores the next valid save after malformed %s JSON", async part => {
        const { key, sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `malformed-${part}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const valid = read();
        if (part === "checkpoint") {
            localStorage.setItem(`${key}:checkpoint:broken`, "{");
        } else {
            localStorage.setItem(key, part === "envelope" ? "{" : JSON.stringify({ data: "{", expiry: Date.now() + 60000 }));
        }
        valid.appStates.isMinimized = true;
        save({ eventName: key, payload: valid });
        expect(read().appStates.isMinimized).toBe(true);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
    });

    it.each(["replacement", "reset"])("uses a valid %s checkpoint despite a malformed base", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `malformed-base-${phase}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = phase === "replacement" ? { requestId: "new" } : undefined;
        next.appStates.conversationState = phase === "replacement" ? ConversationState.Active : ConversationState.Closed;
        save({ eventName: key, payload: next }, old);
        localStorage.setItem(key, "{");
        save({ eventName: key, payload: old, previousChatId: chatKeys(old)[0] });
        expect(defaultClientDataStoreProvider(30).getData(key)).toBe(JSON.stringify(next));
    });

    it.each(["unchanged", "empty", "updated", "removed", "expired", "another tab"])("orders a failed session storage retry (%s)", phase => {
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        const key = `session-retry-${phase}`;
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.sessionStorage);
        const store = defaultClientDataStoreProvider(30, StorageType.sessionStorage);
        const event = (topic: string) => ({ eventName: key, payload: { domainStates: { liveChatContext, customContext: { topic } } } });
        if (phase !== "empty") {
            save(event("initial"));
        }
        jest.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
            throw new DOMException("Quota exceeded", "QuotaExceededError");
        });
        const delayed = save(event("retry"));
        expect(store.getData(key)).toBe(phase === "empty" ? undefined : JSON.stringify(event("initial").payload));
        if (phase === "updated") {
            save(event("latest"));
        } else if (phase === "removed") {
            store.removeData(key);
        } else if (phase === "expired") {
            clock.mockReturnValue(now + 30 * 60000 + 1);
        } else if (phase === "another tab" && delayed.retryCheckpoint) {
            delayed.retryCheckpoint.sessionWriterId = "other-tab";
            store.removeData(key);
        } else {
            clock.mockReturnValue(now + 60000);
        }
        BroadcastService.getAnyMessage().next(delayed);
        const expected = phase === "removed" || phase === "expired" ? undefined : event(phase === "updated" ? "latest" : "retry").payload;
        expect(store.getData(key) ?? undefined).toBe(JSON.stringify(expected));
        if (phase === "unchanged") {
            clock.mockReturnValue(now + 30 * 60000 + 1);
            expect(store.getData(key)).toBeNull();
        }
    });

    it("does not treat an unreadable session entry as an empty slot for a retry", () => {
        const key = "unreadable-session";
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.sessionStorage);
        jest.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
            throw new DOMException("Storage unavailable", "SecurityError");
        });
        const delayed = save({ eventName: key, payload: { domainStates: { liveChatContext } } });
        BroadcastService.getAnyMessage().next(delayed);
        expect(sessionStorage.getItem(key)).toBeNull();
    });

    it.each(["busy", "unavailable", "reservation"].flatMap(failure =>
        ["remove", "close", "replace"].map(action => ({ failure, action }))
    ))("does not replay a shared write without a safe base ($failure, $action)", async ({ failure, action }) => {
        const { sdk, key, props, read } = setup(false, ConversationState.Active, liveChatContext, {
            widgetId: `unreadable-${failure}-${action}`
        });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const active = read();
        save({ eventName: key, payload: active });
        const update = read();
        update.appStates.isMinimized = true;
        const get = Storage.prototype.getItem;
        let failures = 0;
        const contention = failure === "busy" ? rotateCheckpoints(key, active, 3, "same") : undefined;
        const spy = contention?.spy ?? jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
            if (failure === "reservation" ? name.startsWith(`${key}:writer:`) : name === key) {
                failures++;
                throw new DOMException("Storage unavailable", "SecurityError");
            }
            return get.call(this, name);
        });
        const delayed = save({ eventName: key, payload: update });
        spy.mockRestore();
        expect(contention?.count() ?? failures).toBe(contention ? 3 : 1);
        expect(Object.keys(localStorage).some(name => name.startsWith(`${key}:writer:`))).toBe(false);
        expect(read().appStates.isMinimized).not.toBe(true);

        const next = read();
        if (action === "remove") {
            store.removeData(key);
        } else {
            next.domainStates.liveChatContext = action === "replace" ? { requestId: "other", chatToken: { chatId: "other-chat" } } : undefined;
            next.appStates.conversationState = action === "replace" ? ConversationState.Active : ConversationState.Closed;
            other({ eventName: key, payload: next });
        }
        const expected = store.getData(key);
        BroadcastService.getAnyMessage().next(delayed);
        expect(store.getData(key)).toBe(expected);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        if (action === "replace") {
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: next.domainStates.liveChatContext }));
        } else {
            expect(sdk.getConversationDetails).not.toHaveBeenCalled();
            expect(sdk.startChat).not.toHaveBeenCalled();
        }
    });

    it.each(["busy", "unavailable", "reservation", "known"])("guards a retry after the generation recheck fails (%s)", failure => {
        const key = `unverified-generation-${failure}`;
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const event = { eventName: key, payload: { domainStates: { liveChatContext }, appStates: { conversationState: ConversationState.Active } } };
        if (failure === "known") {
            save({ eventName: key, payload: { ...event.payload, domainStates: { liveChatContext: { requestId: "prior" } } } });
        }
        const get = Storage.prototype.getItem;
        let reads = 0;
        const spy = jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
            if ((failure === "reservation" ? name.startsWith(`${key}:writer:`) : name === key) && ++reads === 2) {
                throw failure === "busy" ? new ChatCacheBusyError() : new DOMException("Storage unavailable", "SecurityError");
            }
            return get.call(this, name);
        });
        const delayed = save(event);
        spy.mockRestore();
        expect(reads).toBe(2);
        if (failure !== "known") {
            store.removeData(key);
        }
        BroadcastService.getAnyMessage().next(delayed);
        expect(store.getData(key)).toBe(failure === "known" ? JSON.stringify(event.payload) : undefined);
    });

    it("does not repeat an unverified write when storage also rejects writer cleanup", () => {
        const key = "unverified-cleanup";
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const unavailable = () => { throw new DOMException("Storage unavailable", "SecurityError"); };
        jest.spyOn(Storage.prototype, "getItem").mockImplementationOnce(unavailable);
        jest.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(unavailable);
        const delayed = save({ eventName: key, payload: { domainStates: { liveChatContext } } });
        store.removeData(key);
        BroadcastService.getAnyMessage().next(delayed);
        expect(store.getData(key)).toBeUndefined();
    });

    it.each(["remove", "replace"])("does not replay a rejected chat after discard markers are removed (%s)", action => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `discarded-retry-${action}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const active = read();
        save({ eventName: key, payload: active });
        save({ eventName: key, payload: { domainStates: {}, appStates: { conversationState: ConversationState.Closed } } }, active);
        const stale = save({ eventName: key, payload: active });
        store.removeData(key);
        if (action === "replace") {
            save({ eventName: key, payload: { ...active, domainStates: { liveChatContext: { requestId: "new" } } } });
        }
        const expected = store.getData(key);
        BroadcastService.getAnyMessage().next(stale);
        expect(store.getData(key)).toBe(expected);
    });

    it.each(["removeItem", "clear", "setItem"])("respects native sessionStorage.%s after a failed restore write", operation => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, {
            widgetId: `native-session-${operation}`, useSessionStorage: true, signedOut: true
        });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.sessionStorage);
        const active = read();
        expect(active.appStates).toMatchObject({ conversationState: ConversationState.Active, isUserAuthenticated: true });
        active.appStates.isMinimized = true;
        jest.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
            throw new DOMException("Quota exceeded", "QuotaExceededError");
        });
        const delayed = save({ eventName: key, payload: active });
        expect(delayed.retryCheckpoint).toBeDefined();
        if (operation === "removeItem") {
            sessionStorage.removeItem(key);
        } else if (operation === "clear") {
            sessionStorage.clear();
        } else {
            const newer = read();
            newer.appStates.isUserAuthenticated = false;
            const entry = JSON.parse(sessionStorage.getItem(key) ?? "");
            sessionStorage.setItem(key, JSON.stringify({ ...entry, data: JSON.stringify(newer) }));
        }
        const expected = sessionStorage.getItem(key);
        BroadcastService.getAnyMessage().next(delayed);
        expect(sessionStorage.getItem(key)).toBe(expected);
    });

    it("keeps a pending restore update in session storage and accepts another tab's update", async () => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Active, liveChatContext, { useSessionStorage: true });
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        post.mockImplementation(() => undefined);
        render(<LiveChatWidget {...props} />);
        const messages = BroadcastService.getAnyMessage();
        act(() => messages.next({ eventName: BroadcastEvent.SetCustomContext, payload: { topic: "local" } }));
        expect(read().domainStates.customContext).toEqual({ topic: "local" });
        expect(localStorage.getItem(key)).toBeNull();
        const other = read();
        other.domainStates.customContext = { topic: "other" };
        const update = { eventName: key, payload: other, restoreWriterId: "other-tab" };
        act(() => messages.next(update));
        expect(read().domainStates.customContext).toEqual({ topic: "other" });
    });

    it.each([
        { entry: "button", signedOut: false }, { entry: "prechat", signedOut: false },
        { entry: "button", signedOut: true }, { entry: "prechat", signedOut: true }
    ])("keeps only the resumable chat during adapter setup after mount (%j)", async ({ entry, signedOut }) => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Closed, undefined, { signedOut });
        const widget = render(<LiveChatWidget {...props} />);
        if (entry === "prechat") {
            sdk.getPreChatSurvey.mockResolvedValue(JSON.stringify({ type: "AdaptiveCard", body: [] }));
            fireEvent.click(widget.getByText("Start"));
            await widget.findByText("Submit");
        }
        const saved = read();
        saved.appStates.conversationState = ConversationState.Active;
        saved.appStates.isUserAuthenticated = signedOut;
        saved.domainStates.liveChatContext = liveChatContext;
        saved.domainStates.citations = { previous: "previous chat" };
        defaultClientDataStoreProvider(30).setData(key, JSON.stringify(saved));
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        const expected = signedOut ? replacement : liveChatContext;
        let atStart: ReturnType<typeof read> | undefined;
        let atAdapter: ReturnType<typeof read> | undefined;
        sdk.startChat.mockImplementationOnce(() => {
            atStart = read();
            return Promise.resolve();
        });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        sdk.createChatAdapter.mockImplementationOnce(() => {
            atAdapter = read();
            return new Promise(() => undefined);
        });
        if (signedOut) {
            post.mockImplementation(() => undefined);
        }
        fireEvent.click(widget.getByText(entry === "button" ? "Start" : "Submit"));
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        expect(atStart?.domainStates.liveChatContext).toEqual(signedOut ? undefined : liveChatContext);
        expect(atAdapter?.domainStates.liveChatContext).toEqual(expected);
        if (signedOut) {
            expect(atAdapter?.domainStates.citations).not.toHaveProperty("previous");
        }
        widget.unmount();
        expect(read().appStates.conversationState).toBe(ConversationState.Active);
        expect(read().domainStates.liveChatContext).toEqual(expected);
    });

    it.each([
        { entry: "button", header: false }, { entry: "prechat", header: false },
        { entry: "button", header: true }, { entry: "prechat", header: true }
    ])("keeps updates during restore and after adapter setup (%j)", async ({ entry, header }) => {
        const { sdk, props, key, read } = setup(false, ConversationState.Closed);
        props.controlProps.hideHeader = !header;
        const widget = render(<LiveChatWidget {...props} />);
        if (entry === "prechat") {
            sdk.getPreChatSurvey.mockResolvedValue(JSON.stringify({ type: "AdaptiveCard", body: [] }));
            fireEvent.click(widget.getByText("Start"));
            await widget.findByText("Submit");
        }
        const saved = read();
        saved.appStates.conversationState = ConversationState.Active;
        saved.appStates.isMinimized = false;
        saved.appStates.unreadMessageCount = 3;
        saved.domainStates.customContext = { topic: "previous" };
        saved.domainStates.liveChatContext = liveChatContext;
        defaultClientDataStoreProvider(30).setData(key, JSON.stringify(saved));
        let finishAdapter!: () => void;
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.createChatAdapter.mockReturnValueOnce(new Promise<void>(resolve => { finishAdapter = resolve; }));
        fireEvent.click(widget.getByText(entry === "button" ? "Start" : "Submit"));
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        const customContext = { topic: "updated" };
        if (header) {
            TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
            act(() => {
                BroadcastService.postMessage({ eventName: BroadcastEvent.StartChat, payload: { customContext } });
                BroadcastService.postMessage({ eventName: BroadcastEvent.MidConversationAuthSucceeded, payload: { isAuthenticated: true } });
            });
            fireEvent.click(widget.getByText("Minimize"));
        } else {
            act(() => {
                BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: customContext });
                BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } });
            });
        }
        const pending = read();
        await act(async () => { finishAdapter(); });
        expect(sdk.getChatToken).toHaveBeenCalled();
        for (const snapshot of [pending, read()]) {
            expect(snapshot).toMatchObject({
                appStates: { conversationState: ConversationState.Active, isMinimized: true, isUserAuthenticated: header, unreadMessageCount: header ? 0 : 3 },
                domainStates: { liveChatContext, customContext }
            });
        }
    });

    it.each(["button", "prechat"])("does not restore a chat cleared by RaiseErrorEvent during %s setup", async entry => {
        const { sdk, props, key, read } = setup(false, ConversationState.Closed, undefined, { widgetId: `error-${entry}` });
        const widget = render(<LiveChatWidget {...props} />);
        if (entry === "prechat") {
            sdk.getPreChatSurvey.mockResolvedValue(JSON.stringify({ type: "AdaptiveCard", body: [] }));
            fireEvent.click(widget.getByText("Start"));
            await widget.findByText("Submit");
        }
        const saved = read();
        saved.appStates.conversationState = ConversationState.Active;
        saved.domainStates.liveChatContext = liveChatContext;
        saved.domainStates.chatToken = liveChatContext.chatToken;
        defaultClientDataStoreProvider(30).setData(key, JSON.stringify(saved));
        let finishSetup!: () => void;
        sdk.startChat.mockResolvedValueOnce(undefined);
        if (entry === "button") {
            sdk.createChatAdapter.mockReturnValueOnce(new Promise<void>(resolve => { finishSetup = resolve; }));
            sdk.getChatToken.mockResolvedValue(liveChatContext.chatToken);
        } else {
            sdk.createChatAdapter.mockResolvedValueOnce({});
            sdk.getChatToken.mockReturnValueOnce(new Promise(resolve => { finishSetup = () => resolve(liveChatContext.chatToken); }));
        }
        fireEvent.click(widget.getByText(entry === "button" ? "Start" : "Submit"));
        await waitFor(() => expect(entry === "button" ? sdk.createChatAdapter : sdk.getChatToken).toHaveBeenCalled());
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.RaiseErrorEvent }));
        const pending = read();
        await act(async () => { finishSetup(); });
        const cleared = [pending, read()].map(({ appStates, domainStates }) => [
            appStates.conversationState === ConversationState.Active, domainStates.liveChatContext, domainStates.chatToken
        ]);
        expect(cleared).toEqual([[false, undefined, undefined], [false, undefined, undefined]]);
        act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: saved }));
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    it.each(["end", "error", "end during lookup", "error with reconnect"])("rejects a late active broadcast after %s cleanup of a restored chat", async phase => {
        const widgetId = `closed-${phase}`;
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, {
            widgetId, popoutReconnectId: phase === "error with reconnect" ? "previous" : undefined
        });
        let finishLookup: (() => void) | undefined;
        if (phase === "end during lookup") {
            sdk.getConversationDetails.mockReturnValueOnce(new Promise(resolve => { finishLookup = () => resolve({ state: LiveWorkItemState.Active }); }));
        }
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.createChatAdapter.mockResolvedValue({});
        sdk.getChatToken.mockResolvedValue(liveChatContext.chatToken);
        sdk.getCurrentLiveChatContext.mockResolvedValue(liveChatContext);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        const active = read();
        expect(active.appStates.conversationState).toBe(ConversationState.Active);
        expect(active.domainStates.liveChatContext).toEqual(liveChatContext);
        TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
        const eventName = phase.startsWith("end") ? getWidgetEndChatEventName("org", widgetId, "") : BroadcastEvent.RaiseErrorEvent;
        await act(async () => { BroadcastService.postMessage({ eventName, payload: { runtimeId: "another-tab" } }); });
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(read().appStates.reconnectId).toBeUndefined();
        act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: active }));
        expect(read().domainStates.liveChatContext).toBeUndefined();
        if (finishLookup) {
            await act(async () => { finishLookup?.(); });
            expect(sdk.startChat).not.toHaveBeenCalled();
        }
    });

    it.each([
        "error", "cross-tab close", "cross-tab close with replacement", "local close", "local close with replacement",
        "persistent SDK end", "persistent SDK end with replacement",
        "persistent local close", "persistent local close with replacement"
    ])("rejects delayed chat IDs after unbatched legacy %s", async phase => {
        const widgetId = `legacy-${phase}`;
        const persistent = phase.startsWith("persistent");
        const localOnly = phase.startsWith("persistent local close");
        const { sdk, props, key, read } = setup(false, ConversationState.Active, persistent ? undefined : liveChatContext, {
            widgetId, popoutReconnectId: "previous"
        });
        if (persistent) {
            Object.assign(props.chatConfig.LiveWSAndLiveChatEngJoin, { msdyn_conversationmode: ConversationMode.Persistent });
            const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }));
            Object.assign(sdk, { chatSDKConfig: { getAuthToken: async () => `test.${payload}.test` } });
        }
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active, canRenderPostChat: "false" });
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.createChatAdapter.mockResolvedValue({ end: jest.fn() });
        sdk.getChatToken.mockResolvedValue(liveChatContext.chatToken);
        sdk.getCurrentLiveChatContext.mockResolvedValue(liveChatContext);
        await act(async () => { render(<LiveChatWidget {...props} />, { legacyRoot: true }); });
        const replay = read();
        expect(replay.appStates.reconnectId).toBe("previous");
        const updates = [replay];
        if (persistent) {
            expect(replay.appStates.conversationState).toBe(ConversationState.Active);
            expect(replay.domainStates.liveChatContext).toBeUndefined();
            expect(replay.domainStates.chatToken).toEqual(liveChatContext.chatToken);
            const tokenOnly = read();
            tokenOnly.appStates.reconnectId = undefined;
            updates.unshift(tokenOnly);
        }
        replay.domainStates.liveChatContext = undefined;
        replay.domainStates.chatToken = undefined;
        TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
        const destroy = jest.spyOn(FacadeChatSDK.prototype, "destroy");
        let finishClose: (() => void) | undefined;
        if (phase.startsWith("local") || phase.startsWith("persistent SDK end")) {
            Object.assign(sdk, { conversation: {} });
            sdk.endChat.mockReturnValueOnce(new Promise<void>(resolve => { finishClose = resolve; }));
            await act(async () => { BroadcastService.postMessage({ eventName: BroadcastEvent.InitiateEndChat }); });
            expect(sdk.endChat).toHaveBeenCalledTimes(1);
        }
        const replacement = phase.endsWith("with replacement") ? { requestId: "newer" } : undefined;
        if (replacement) {
            const newer = read();
            newer.domainStates.liveChatContext = replacement;
            newer.domainStates.chatToken = undefined;
            newer.appStates.reconnectId = undefined;
            act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: newer }));
            expect(read().domainStates.liveChatContext).toEqual(replacement);
        }
        // Deliver outside act's synchronous batch, as for a browser broadcast.
        await act(async () => {
            await Promise.resolve();
            if (finishClose) {
                finishClose();
            } else if (localOnly) {
                BroadcastService.postMessage({ eventName: BroadcastEvent.InitiateEndChat });
            } else {
                const eventName = phase === "error" ? BroadcastEvent.RaiseErrorEvent : getWidgetEndChatEventName("org", widgetId, "");
                BroadcastService.postMessage({ eventName, payload: { runtimeId: "another-tab" } });
            }
        });
        if (persistent) {
            expect(sdk.endChat).toHaveBeenCalledTimes(localOnly ? 0 : 1);
            expect(destroy.mock.instances.some((facade: unknown) =>
                facade instanceof FacadeChatSDK && facade.getChatSDK() === sdk && !facade.isTokenSet())).toBe(true);
        }
        expect(read().domainStates.liveChatContext).toEqual(replacement);
        expect(read().appStates.reconnectId).toBeUndefined();
        for (const payload of updates) {
            act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload }));
            const cached = read();
            expect(cached.appStates.reconnectId).toBeUndefined();
            expect(cached.domainStates.liveChatContext).toEqual(replacement);
            expect(cached.domainStates.chatToken).toBeUndefined();
            if (persistent) {
                expect(cached.appStates.conversationState).toBe(replacement ? ConversationState.Active : ConversationState.Closed);
            }
        }
    });

    it("discards the signed-out reconnect and its replacement when an error cancels adapter setup", async () => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, {
            widgetId: "cancel-replaced-reconnect", popoutReconnectId: "previous", signedOut: true
        });
        const original = read();
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        const widget = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        const active = read();
        expect(active.domainStates.liveChatContext).toEqual(replacement);
        expect(active.appStates.conversationState).toBe(ConversationState.Active);
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.RaiseErrorEvent }));
        expect(read().domainStates.liveChatContext).toBeUndefined();
        for (const payload of [original, active]) {
            act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload }));
            expect(read().domainStates.liveChatContext).toBeUndefined();
            expect(read().appStates.reconnectId).toBeUndefined();
        }
        widget.unmount();
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(1);
        // A popout starts a fresh chat automatically, without either saved identity.
        expect(sdk.startChat).toHaveBeenCalledTimes(2);
        expect(sdk.startChat).not.toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: expect.anything() }));
        expect(sdk.startChat).not.toHaveBeenNthCalledWith(2, expect.objectContaining({ reconnectId: expect.anything() }));
    });

    const closeDuringLookup = async (widgetId: string) => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId });
        const saved = read();
        let finishLookup!: (state: LiveWorkItemState) => void;
        sdk.getConversationDetails.mockReturnValueOnce(new Promise(resolve => { finishLookup = state => resolve({ state }); }))
            .mockResolvedValue({ state: LiveWorkItemState.Active });
        const widget = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext }));
        TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
        await act(async () => {
            BroadcastService.postMessage({ eventName: getWidgetEndChatEventName("org", widgetId, ""), payload: { runtimeId: "another-tab" } });
        });
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        expect(sdk.startChat).not.toHaveBeenCalled();
        return { widget, sdk, key, read, saved, finishLookup };
    };

    it.each([LiveWorkItemState.Active, LiveWorkItemState.Closed])("allows a fresh start after another tab closes a pending lookup (late result: %s)", async state => {
        const { sdk, widget, read, finishLookup } = await closeDuringLookup(`reopen-during-lookup-${state}`);
        const fresh = { requestId: "fresh", chatToken: { chatId: "fresh-chat" } };
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.createChatAdapter.mockResolvedValue({});
        sdk.getChatToken.mockResolvedValue(fresh.chatToken);
        sdk.getCurrentLiveChatContext.mockResolvedValue(fresh);
        await act(async () => { fireEvent.click(widget.getByText("Start")); });
        expect(sdk.startChat).toHaveBeenCalledTimes(1);
        expect(sdk.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: expect.anything() }));
        expect(read().domainStates.liveChatContext).toEqual(fresh);

        await act(async () => { finishLookup(state); });
        expect(sdk.startChat).toHaveBeenCalledTimes(1);
        expect(sdk.endChat).not.toHaveBeenCalled();
        expect(read().appStates.conversationState).toBe(ConversationState.Active);
        expect(read().domainStates.liveChatContext).toEqual(fresh);
    });

    it("keeps a newer restore pending when the closed chat's lookup returns", async () => {
        const { sdk, widget, key, read, saved: newer, finishLookup } = await closeDuringLookup("reopen-with-new-restore");
        newer.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        act(() => BroadcastService.postMessage({ eventName: key, payload: newer }));
        await act(async () => { fireEvent.click(widget.getByText("Start")); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: newer.domainStates.liveChatContext }));
        await act(async () => { finishLookup(LiveWorkItemState.Active); });
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: { topic: "new" } }));
        expect(sdk.startChat).toHaveBeenCalledTimes(1);
        expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
        expect(read().domainStates.customContext).toEqual({ topic: "new" });
        expect(read().appStates.conversationState).toBe(ConversationState.Active);
    });

    it.each(["SDK end", "survey", "replacement", "SDK start"])("keeps the post-chat survey when a restore completes late (%s)", async phase => {
        const widgetId = `post-chat-${phase}`;
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId });
        Object.assign(props.chatConfig.LiveWSAndLiveChatEngJoin, { msdyn_postconversationsurveyenable: "true" });
        Object.assign(sdk, {
            getLiveChatConfig: async () => props.chatConfig,
            getPostChatSurveyContext: async () => ({})
        });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active, canRenderPostChat: "true", participantType: ParticipantType.User });
        sdk.getChatToken.mockResolvedValue(liveChatContext.chatToken);
        sdk.getCurrentLiveChatContext.mockResolvedValue(liveChatContext);
        const adapter = { end: jest.fn() };
        const starting = phase === "SDK start";
        let finish!: () => void;
        if (starting) {
            sdk.startChat.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
            sdk.createChatAdapter.mockResolvedValue(adapter);
        } else {
            sdk.startChat.mockResolvedValueOnce(undefined);
            sdk.createChatAdapter.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(adapter); }));
            Object.assign(sdk, { conversation: {} });
        }
        const widget = render(<LiveChatWidget {...props} componentOverrides={{ postChatSurveyPane: <div>Survey</div> }} />);
        await waitFor(() => expect(starting ? sdk.startChat : sdk.createChatAdapter).toHaveBeenCalled());
        const newer = read();
        newer.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        const replace = phase === "replacement";
        let finishEnd!: () => void;
        sdk.endChat.mockReturnValueOnce(new Promise<void>(resolve => { finishEnd = resolve; }));
        TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
        jest.useFakeTimers();
        try {
            await act(async () => { BroadcastService.postMessage({ eventName: BroadcastEvent.InitiateEndChat }); });
            expect(sdk.endChat).toHaveBeenCalledTimes(starting ? 0 : 1);
            if (phase === "SDK end") {
                await act(async () => { finish(); });
                expect(sdk.getChatToken).not.toHaveBeenCalled();
            }
            await act(async () => { finishEnd(); });
            await act(async () => { jest.advanceTimersByTime(Constants.PostChatLoadingDurationInMs); });
            expect(widget.queryByText("Survey")).not.toBeNull();
            expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
            if (replace) {
                act(() => BroadcastService.postMessage({ eventName: key, payload: newer }));
                expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
            }
            if (phase !== "SDK end") {
                await act(async () => { finish(); });
            }
            expect(widget.queryByText("Survey")).not.toBeNull();
            expect(read().appStates.conversationState).toBe(replace ? ConversationState.Active : ConversationState.Postchat);
            expect(read().domainStates.liveChatContext).toEqual(replace ? newer.domainStates.liveChatContext : liveChatContext);
            expect(sdk.getChatToken).not.toHaveBeenCalled();
            expect(sdk.createChatAdapter).toHaveBeenCalledTimes(starting ? 0 : 1);
            expect(adapter.end).toHaveBeenCalledTimes(starting ? 0 : 1);
            expect(sdk.endChat).toHaveBeenCalledTimes(1);
            if (starting) {
                expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: true });
            }
        } finally {
            jest.useRealTimers();
            // Close the survey to reset the shared reducer's conversationEndedBy.
            act(() => BroadcastService.postMessage({ eventName: getWidgetEndChatEventName("org", widgetId, ""), payload: { runtimeId: "another-tab" } }));
        }
    });

    it.each([false, true])("releases a late SDK start after another tab closes the chat (signed out: %s)", async signedOut => {
        const widgetId = `close-during-start-${signedOut}`;
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId, signedOut });
        let finish!: () => void;
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
        render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalled());
        TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
        await act(async () => {
            BroadcastService.postMessage({ eventName: getWidgetEndChatEventName("org", widgetId, ""), payload: { runtimeId: "another-tab" } });
        });
        expect(sdk.endChat).not.toHaveBeenCalled();
        await act(async () => { finish(); });
        expect(sdk.createChatAdapter).not.toHaveBeenCalled();
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        expect(sdk.endChat).toHaveBeenCalledTimes(1);
        expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: !signedOut });
    });

    it.each(["reload", "reconnect", "replacement", "replacement context"])("cancels a pending %s on RaiseErrorEvent", async phase => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, {
            signedOut: phase.startsWith("replacement"), autoReconnect: phase === "reconnect", widgetId: `cancel-${phase}`
        });
        const context = phase === "reload" ? liveChatContext : { requestId: "new", chatToken: { chatId: "new-chat" } };
        let finish!: () => void;
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.createChatAdapter.mockResolvedValue({});
        sdk.getChatToken.mockResolvedValue(context.chatToken);
        sdk.getCurrentLiveChatContext.mockResolvedValue(context);
        if (phase === "reconnect") {
            sdk.getChatReconnectContext.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ reconnectId: "late" }); }));
        } else if (phase === "replacement context") {
            sdk.startChat.mockResolvedValueOnce(undefined);
            sdk.getCurrentLiveChatContext.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(context); }));
        } else {
            sdk.startChat.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
        }
        render(<LiveChatWidget {...props} />);
        const pending = phase === "reconnect" ? sdk.getChatReconnectContext :
            phase === "replacement context" ? sdk.getCurrentLiveChatContext : sdk.startChat;
        await waitFor(() => expect(pending).toHaveBeenCalled());
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.RaiseErrorEvent }));
        await act(async () => { finish(); });
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        expect(read().appStates.reconnectId).toBeUndefined();
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(read().domainStates.chatToken).toBeUndefined();
        expect(sdk.createChatAdapter).not.toHaveBeenCalled();
        if (phase === "reconnect") {
            expect(sdk.endChat).not.toHaveBeenCalled();
        } else {
            expect(sdk.endChat).toHaveBeenCalledTimes(1);
            expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: phase === "reload" });
        }
    });

    it.each(["cross-tab close", "error reset", "live"])("handles a successful authenticated reconnect lookup after %s", async phase => {
        const widgetId = `auth-reconnect-${phase}`;
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, { autoReconnect: true, signedOut: true, widgetId });
        let finish!: () => void;
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ reconnectId: "late" }); }));
        render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getChatReconnectContext).toHaveBeenCalled());
        if (phase !== "live") {
            TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
            const eventName = phase === "error reset" ? BroadcastEvent.RaiseErrorEvent : getWidgetEndChatEventName("org", widgetId, "");
            act(() => BroadcastService.postMessage({ eventName, payload: { runtimeId: "another-tab" } }));
            expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        }
        const token = phase === "live" ? "lookup" : "replacement";
        Object.assign(sdk, { authenticatedUserToken: token });
        await act(async () => { finish(); });
        expect(sdk).toHaveProperty("authenticatedUserToken", phase === "live" ? null : token);
        if (phase !== "live") {
            expect(sdk.startChat).not.toHaveBeenCalled();
            expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        }
    });

    it.each(["cross-tab close", "error reset"])("ignores a reconnect authentication failure after %s", async phase => {
        const widgetId = `reject-reconnect-${phase}`;
        const { sdk, props, read, post, key } = setup(false, ConversationState.Active, liveChatContext, { autoReconnect: true, widgetId });
        let reject!: (reason: Error) => void;
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
        render(<LiveChatWidget {...props} controlProps={{ ...props.controlProps, hideErrorUIPane: phase === "error reset" }} />);
        await waitFor(() => expect(sdk.getChatReconnectContext).toHaveBeenCalled());
        TelemetryManager.InternalTelemetryData = { ...defaultInternalTelemetryData, lcwRuntimeId: "test" };
        const eventName = phase === "error reset" ? BroadcastEvent.RaiseErrorEvent : getWidgetEndChatEventName("org", widgetId, "");
        act(() => BroadcastService.postMessage({ eventName, payload: { runtimeId: "another-tab" } }));
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        post.mockClear();
        await act(async () => { reject(new Error(WidgetLoadCustomErrorString.AuthenticationFailedErrorString)); });
        expect(post).not.toHaveBeenCalledWith(expect.objectContaining({
            eventName: key, payload: expect.objectContaining({ appStates: expect.objectContaining({ startChatFailed: true }) })
        }));
        expect(read().appStates).toMatchObject({ conversationState: ConversationState.Closed, startChatFailed: false });
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(sdk.startChat).not.toHaveBeenCalled();
    });

    it.each(["start", "adapter", "token", "replacement context", "final context"])("stays closed when %s rejects after restore cancellation", async phase => {
        const signedOut = phase === "replacement context";
        const { sdk, props, read, post } = setup(false, ConversationState.Active, liveChatContext, { signedOut, widgetId: `reject-${phase}` });
        let reject!: (reason: Error) => void;
        const pending = new Promise<void>((_, fail) => { reject = fail; });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockResolvedValue(undefined);
        const adapter = { end: jest.fn() };
        if (phase === "final context") {
            adapter.end.mockImplementation(() => { throw new Error("Adapter already disconnected"); });
        }
        sdk.createChatAdapter.mockResolvedValue(adapter);
        sdk.getChatToken.mockResolvedValue(liveChatContext.chatToken);
        const blocked = phase === "start" ? sdk.startChat : phase === "adapter" ? sdk.createChatAdapter :
            phase === "token" ? sdk.getChatToken : sdk.getCurrentLiveChatContext;
        blocked.mockReturnValueOnce(pending);
        const widget = render(<LiveChatWidget {...props} controlProps={{ ...props.controlProps, hideErrorUIPane: phase === "adapter" }} />);
        await waitFor(() => expect(blocked).toHaveBeenCalled());
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.RaiseErrorEvent }));
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        expect(widget.getByText("Start")).toBeDefined();
        post.mockClear();
        await act(async () => { reject(new Error("Late failure")); });
        expect(read().appStates).toMatchObject({ conversationState: ConversationState.Closed, startChatFailed: false });
        expect(widget.getByText("Start")).toBeDefined();
        expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ eventName: BroadcastEvent.OnWidgetError }));
        if (signedOut) {
            expect(sdk.createChatAdapter).not.toHaveBeenCalled();
        }
        if (phase === "token" || phase === "final context") {
            expect(adapter.end).toHaveBeenCalledTimes(1);
        }
        if (phase === "start") {
            expect(sdk.endChat).not.toHaveBeenCalled();
        } else {
            expect(sdk.endChat).toHaveBeenCalledTimes(1);
            expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: !signedOut });
        }
    });

    it.each([LiveWorkItemState.Closed, LiveWorkItemState.WrapUp])("keeps a visibility disconnect during and after a late restore (%s)", async status => {
        const { sdk, props, key, read } = setup(false, ConversationState.Closed, undefined, { widgetId: `visibility-${status}` });
        const widget = render(<LiveChatWidget {...props} />);
        const saved = read();
        saved.appStates.conversationState = ConversationState.Active;
        saved.domainStates.liveChatContext = liveChatContext;
        defaultClientDataStoreProvider(30).setData(key, JSON.stringify(saved));
        let finishAdapter!: () => void;
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.createChatAdapter.mockReturnValueOnce(new Promise<void>(resolve => { finishAdapter = resolve; }));
        fireEvent.click(widget.getByText("Start"));
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        sdk.getConversationDetails.mockResolvedValue({ state: status });
        await act(async () => {
            BroadcastService.postMessage({ eventName: BroadcastEvent.HideChatVisibilityChangeEvent, payload: { isChatHidden: false } });
        });
        expect(sdk.getConversationDetails).toHaveBeenCalled();
        const pending = read();
        await act(async () => { finishAdapter(); });
        expect(sdk.getChatToken).toHaveBeenCalled();
        expect([pending, read()].map(s => s.appStates.chatDisconnectEventReceived)).toEqual([true, true]);
    });

    it.each([
        { phase: "default" }, { phase: "supplied" }, { phase: "replacement" }, { phase: "removed" }, { phase: "closed" },
        { phase: "busy", error: new ChatCacheBusyError() }, { phase: "unavailable", error: new Error("Unavailable") },
        { phase: "syntax", error: new SyntaxError() }
    ])("reloads the current chat after a fresh start with malformed JSON ($phase)", async ({ phase, error }) => {
        const { sdk, props, key, read } = setup(false, ConversationState.Closed, undefined, { widgetId: `malformed-start-${phase}` });
        const cache = new Map([[key, "{"]]);
        if (phase === "default") {
            localStorage.setItem(key, "{");
        }
        let failure: Error | undefined;
        const contextDataStore = phase === "default" ? undefined : {
            getData: (id: string) => {
                if (failure && id === key) {
                    throw failure;
                }
                return cache.get(id);
            },
            setData: (id: string, value: string) => cache.set(id, value),
            removeData: (id: string) => cache.delete(id)
        };
        const fresh = { requestId: "fresh", chatToken: { chatId: "fresh-chat" } };
        const replacement = read();
        sdk.startChat.mockImplementationOnce(async () => {
            if (phase === "removed") {
                cache.delete(key);
            } else if (phase === "closed") {
                cache.set(key, JSON.stringify(replacement));
            } else if (phase === "replacement" || error) {
                replacement.appStates.conversationState = ConversationState.Active;
                replacement.domainStates.liveChatContext = liveChatContext;
                cache.set(key, JSON.stringify(replacement));
            }
            failure = error;
        });
        sdk.createChatAdapter.mockResolvedValue({});
        sdk.getChatToken.mockResolvedValue(fresh.chatToken);
        sdk.getCurrentLiveChatContext.mockResolvedValue(fresh);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        const widget = render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />);
        if (contextDataStore) {
            expect(cache.get(key)).toBe("{");
        }
        await act(async () => { fireEvent.click(widget.getByText("Start")); });
        expect(sdk.startChat).toHaveBeenCalledTimes(1);
        expect(sdk.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: expect.anything() }));
        expect(sdk.getCurrentLiveChatContext).toHaveBeenCalled();
        widget.unmount();

        failure = undefined;
        const expected = phase === "replacement" || error ? liveChatContext : fresh;
        sdk.getConversationDetails.mockClear();
        await act(async () => { render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />); });
        if (phase === "removed" || phase === "closed") {
            expect(sdk.getConversationDetails).not.toHaveBeenCalled();
            expect(sdk.startChat).toHaveBeenCalledTimes(1);
            return;
        }
        expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext: expected });
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: expected }));
    });

    it.each([new SyntaxError("Provider"), new ChatCacheBusyError("Busy"), new Error("Unavailable")])(
        "retries a thrown supplied-store read instead of starting over ($message)", async error => {
            const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `throw-${error.message}` });
            const cache = new Map([[key, JSON.stringify(read())]]);
            const contextDataStore = {
                getData: jest.fn((id: string) => cache.get(id)).mockImplementationOnce(() => { throw error; }),
                setData: jest.fn((id: string, value: string) => cache.set(id, value)),
                removeData: (id: string) => cache.delete(id)
            };
            sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
            render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />);
            expect(contextDataStore.setData).not.toHaveBeenCalled();
            await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext })));
        }
    );

    it.each([new SyntaxError("Provider"), new ChatCacheBusyError("Busy"), new Error("Unavailable")])(
        "does not start a duplicate chat when a supplied store fails during selection (%#)", async error => {
            const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `selection-${error.message}` });
            const cache = new Map<string, string>();
            let unavailable = false;
            const contextDataStore = {
                getData: (id: string) => {
                    if (unavailable && id === key) {
                        throw error;
                    }
                    return cache.get(id);
                },
                setData: (id: string, value: string) => cache.set(id, value),
                removeData: (id: string) => cache.delete(id)
            };
            const widget = render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />);
            cache.set(key, JSON.stringify(read()));
            unavailable = true;
            await act(async () => { fireEvent.click(widget.getByText("Start")); });
            expect(sdk.startChat).not.toHaveBeenCalled();
            unavailable = false;
            await act(async () => { fireEvent.click(widget.getByText("Start")); });
            expect(sdk.startChat).toHaveBeenCalledTimes(1);
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        }
    );

    it.each(["reset", "replacement", "cleanup"])("does not republish an authenticated chat after another writer saves a %s to the supplied store", async phase => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `shared-${phase}` });
        const saved = read();
        saved.appStates.isUserAuthenticated = true;
        const cache = new Map([[key, JSON.stringify(saved)]]);
        const contextDataStore = {
            getData: (id: string) => cache.get(id),
            setData: (id: string, value: string) => cache.set(id, value),
            removeData: (id: string) => cache.delete(id)
        };
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalled());
        const current = read();
        current.appStates.conversationState = phase === "replacement" ? ConversationState.Active : ConversationState.Loading;
        current.domainStates.liveChatContext = phase === "replacement" ? { requestId: "new" } : undefined;
        if (phase === "cleanup") {
            current.domainStates.chatToken = liveChatContext.chatToken;
        }
        cache.set(key, JSON.stringify(current));
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        const reload = getLiveChatWidgetContextInitialState({ ...props, contextDataStore });
        expect(reload.domainStates.liveChatContext).toEqual(current.domainStates.liveChatContext);
        expect(reload.appStates.isUserAuthenticated).toBe(false);
    });

    it("writes sign-out and replacement to the supplied store before SDK calls without broadcast delivery", async () => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Closed, undefined, { signedOut: true });
        const saved = read();
        saved.appStates.conversationState = ConversationState.Active;
        saved.appStates.isUserAuthenticated = true;
        saved.domainStates.liveChatContext = liveChatContext;
        const cache = new Map<string, string>();
        const contextDataStore = {
            getData: (id: string) => cache.get(id),
            setData: (id: string, value: string) => cache.set(id, value),
            removeData: (id: string) => cache.delete(id)
        };
        post.mockImplementation(() => undefined);
        const widget = render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />);
        cache.set(key, JSON.stringify(saved));
        const replacement = { requestId: "replacement", chatToken: { chatId: "replacement-chat" } };
        const stored = () => JSON.parse(cache.get(key) ?? "null");
        let atStart: ReturnType<typeof read> | undefined;
        let atAdapter: ReturnType<typeof read> | undefined;
        sdk.startChat.mockImplementationOnce(() => {
            atStart = stored();
            return Promise.resolve();
        });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        sdk.createChatAdapter.mockImplementationOnce(() => {
            atAdapter = stored();
            return new Promise(() => undefined);
        });
        fireEvent.click(widget.getByText("Start"));
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        expect(atStart?.domainStates.liveChatContext).toBeUndefined();
        expect(atStart?.appStates.isUserAuthenticated).toBe(false);
        expect(atAdapter?.domainStates.liveChatContext).toEqual(replacement);
        expect(atAdapter?.appStates.conversationState).toBe(ConversationState.Active);
    });

    it("preserves a concurrent replacement in a coordinated supplied store", async () => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "host-write" });
        const other = read();
        other.domainStates.liveChatContext = { requestId: "other", chatToken: { chatId: "other" } };
        const cache = new Map([[key, JSON.stringify(read())]]);
        let observed = cache.get(key);
        let interrupted = false;
        const contextDataStore = {
            getData: jest.fn((id: string) => {
                observed = cache.get(id);
                return observed;
            }),
            setData: (id: string, value: string) => {
                if (cache.get(id) === observed) {
                    cache.set(id, value);
                }
            },
            removeData: (id: string) => cache.delete(id)
        };
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        const widget = render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalled());
        contextDataStore.getData.mockImplementationOnce(id => cache.get(id)).mockImplementationOnce(id => {
            observed = cache.get(id);
            cache.set(key, JSON.stringify(other));
            interrupted = true;
            return observed;
        });
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: { topic: "edit" } }));
        expect(interrupted).toBe(true);
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        widget.unmount();
        sdk.getConversationDetails.mockClear();
        await act(async () => { render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext: other.domainStates.liveChatContext });
    });

    it("persists changes to the supplied store after the restore finishes", async () => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "host-updates" });
        const cache = new Map([[key, JSON.stringify(read())]]);
        const contextDataStore = {
            getData: (id: string) => cache.get(id),
            setData: (id: string, value: string) => cache.set(id, value),
            removeData: (id: string) => cache.delete(id)
        };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.createChatAdapter.mockResolvedValueOnce({});
        sdk.getCurrentLiveChatContext.mockResolvedValue(liveChatContext);
        await act(async () => { render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />); });
        expect(sdk.getChatToken).toHaveBeenCalled();
        act(() => {
            BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: { topic: "later" } });
            BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } });
        });
        const reload = getLiveChatWidgetContextInitialState({ ...props, contextDataStore });
        expect(reload).toMatchObject({
            appStates: { conversationState: ConversationState.Active, isMinimized: true },
            domainStates: { liveChatContext, customContext: { topic: "later" } }
        });
        expect(read().domainStates.customContext).toBeUndefined();
    });

    it("uses the host snapshot on reload instead of copying a different browser chat into the host store", async () => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "host-only" });
        const host = read();
        host.domainStates.liveChatContext = { requestId: "host", chatToken: { chatId: "host-chat" } };
        const contextDataStore = {
            getData: jest.fn(() => JSON.stringify(host)),
            setData: jest.fn(),
            removeData: jest.fn()
        };
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        render(<LiveChatWidget {...props} contextDataStore={contextDataStore} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalled());
        expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext: host.domainStates.liveChatContext });
        expect(contextDataStore.setData).toHaveBeenCalledWith(key, expect.any(String));
        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
    });

    it("rejects both previous chats after successive sign-outs and expires each marker separately", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        const original = read();
        const second = read();
        const current = read();
        second.domainStates.liveChatContext = { requestId: "second" };
        current.domainStates.liveChatContext = { requestId: "current" };
        save({ eventName: key, payload: second }, original);
        clock.mockReturnValue(now + 60000);
        save({ eventName: key, payload: current }, second);
        const deliver = (payload: typeof original) => BroadcastService.getAnyMessage().next({ eventName: key, payload });
        deliver(original);
        deliver(second);
        expect(read().domainStates.liveChatContext).toEqual(current.domainStates.liveChatContext);
        clock.mockReturnValue(now + 30 * 60000 + 1);
        deliver(original);
        deliver(second);
        expect(read().domainStates.liveChatContext).toEqual(original.domainStates.liveChatContext);
    });

    it("ignores an open tab's untagged signed-out chat across reset and replacement delivery", async () => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Active, liveChatContext, { signedOut: true });
        const old = read();
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        let finishStart!: () => void;
        sdk.startChat.mockReturnValueOnce(new Promise<void>(resolve => { finishStart = resolve; }));
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        post.mockImplementation(() => undefined);
        render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalled());
        const deliver = () => {
            const updates = post.mock.calls.map(([message]) => message).filter(message => message.eventName === key);
            BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
            BroadcastService.getAnyMessage().next(updates[updates.length - 1]);
        };
        act(deliver);
        expect(read().domainStates.liveChatContext).toBeUndefined();
        await act(async () => { finishStart(); });
        act(deliver);
        expect(read().domainStates.liveChatContext).toEqual(replacement);
        const fresh = read();
        fresh.appStates.isMinimized = true;
        act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: fresh }));
        expect(read().appStates.isMinimized).toBe(true);
    });

    it.each([false, true])("does not make a stale lookup restorable through the blocked-storage relay (delivered: %s)", async delivered => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `relay-${delivered}` });
        const saved = read();
        const replacement = { requestId: "replacement", chatToken: { chatId: "replacement-chat" } };
        defaultCacheManager.InternalCache[key] = JSON.stringify(saved);
        jest.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
        let host = JSON.stringify({ ...saved, domainStates: { ...saved.domainStates, liveChatContext: replacement } });
        jest.spyOn(window.parent, "postMessage").mockImplementation(message => {
            if (message?.key === key) {
                host = message.data;
            }
        });
        post.mockImplementation(() => undefined);
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        try {
            const widget = render(<LiveChatWidget {...props} />);
            await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext }));
            const updates = post.mock.calls.map(([event]) => event).filter(event => event.eventName === key);
            expect(updates.length).toBeGreaterThan(1);
            if (delivered) {
                act(() => BroadcastService.getAnyMessage().next(updates[updates.length - 1]));
            }
            widget.unmount();
            defaultCacheManager.InternalCache[key] = host;
            const next = read();
            await act(async () => { render(<LiveChatWidget {...props} />); });
            expect(sdk.getConversationDetails.mock.calls.slice(1)).toEqual(delivered ? [] : [[{ liveChatContext: replacement }]]);
            expect(next.appStates.conversationState).toBe(delivered ? ConversationState.Loading : ConversationState.Active);
            expect(next.domainStates.liveChatContext).toEqual(delivered ? liveChatContext : replacement);
        } finally {
            delete defaultCacheManager.InternalCache[key];
        }
    });

    it("queues a blocked restore write to the host before local delivery", () => {
        const key = "host-restore";
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const parentPost = jest.spyOn(window.parent, "postMessage").mockImplementation(() => undefined);
        jest.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
        const payload = { appStates: { isUserAuthenticated: false }, domainStates: {} };
        const event = save({ eventName: key, payload });
        expect(parentPost).toHaveBeenCalledWith({ key, data: JSON.stringify(payload), type: "localStorage" }, "*");
        expect(event.restoreWriterId).toBeUndefined();
    });

    it.each([StorageType.localStorage, StorageType.sessionStorage])("retries only the latest blocked same-chat snapshot for %s", storageType => {
        const key = `host-same-chat-${storageType}`;
        const save = registerBroadcastServiceForStorage(key, 30, storageType);
        const parentPost = jest.spyOn(window.parent, "postMessage").mockImplementation(() => undefined);
        jest.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
        jest.spyOn(Date, "now").mockReturnValue(Date.now());
        const snapshot = (topic: string, isMinimized: boolean) => ({
            eventName: key, payload: { domainStates: { liveChatContext, customContext: { topic } }, appStates: { isMinimized } }
        });
        const older = save(snapshot("old", false));
        const latest = save(snapshot("new", true));
        expect(parentPost).toHaveBeenCalledTimes(2);
        parentPost.mockClear();
        BroadcastService.getAnyMessage().next(older);
        expect(parentPost).not.toHaveBeenCalled();
        BroadcastService.getAnyMessage().next(latest);
        BroadcastService.getAnyMessage().next(older);
        expect(parentPost).toHaveBeenCalledTimes(1);
        expect(parentPost).toHaveBeenCalledWith({
            key, data: JSON.stringify(latest.payload), type: storageType === StorageType.localStorage ? "localStorage" : "sessionStorage"
        }, "*");
    });

    it.each(["removal", "expiry", "another tab"])("scopes a blocked host retry to its original write after %s", phase => {
        const key = `host-retry-${phase}`;
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const parentPost = jest.spyOn(window.parent, "postMessage").mockImplementation(() => undefined);
        jest.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
        const event = save({ eventName: key, payload: { domainStates: { liveChatContext } } });
        if (phase === "removal") {
            defaultClientDataStoreProvider(30).removeData(key);
        } else if (phase === "expiry") {
            jest.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 60 * 1000 + 1);
        } else if (event.retryCheckpoint) {
            event.retryCheckpoint.hostWriterId = "another-tab";
        }
        parentPost.mockClear();
        BroadcastService.getAnyMessage().next(event);
        expect(parentPost).toHaveBeenCalledTimes(phase === "another tab" ? 1 : 0);
    });

    it("retries only the latest chat with the host when browser storage is blocked", () => {
        const { read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const key = "host-replacement";
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const parentPost = jest.spyOn(window.parent, "postMessage").mockImplementation(() => undefined);
        jest.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
        const original = save({ eventName: key, payload: old });
        const reset = save({ eventName: key, payload: { domainStates: {}, appStates: {} } }, old);
        const replacement = { domainStates: { liveChatContext: { requestId: "replacement" } } };
        const latest = save({ eventName: key, payload: replacement }, old);
        parentPost.mockClear();
        BroadcastService.getAnyMessage().next(original);
        BroadcastService.getAnyMessage().next(reset);
        BroadcastService.getAnyMessage().next(latest);
        expect(parentPost).toHaveBeenCalledTimes(1);
        expect(parentPost).toHaveBeenCalledWith({ key, data: JSON.stringify(replacement), type: "localStorage" }, "*");
    });

    it("does not retry a successful write after a newer update wins before broadcast", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "late-echo" });
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const second = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const prior = read();
        const updated = read();
        updated.appStates.isMinimized = true;
        const write = Storage.prototype.setItem;
        let updatedAfterCommit = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            write.call(this, name, value);
            if (!updatedAfterCommit && name === key) {
                updatedAfterCommit = true;
                second({ eventName: key, payload: updated });
            }
        });
        const event = first({ eventName: key, payload: prior });
        expect(updatedAfterCommit).toBe(true);
        expect(read().appStates.isMinimized).toBe(true);
        BroadcastService.getAnyMessage().next(event);
        expect(read().appStates.isMinimized).toBe(true);
    });

    it.each([false, true])("does not replay a committed chat over a newer update after a checkpoint quota failure (expired: %s)", expired => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "checkpoint-quota" });
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const prior = read();
        prior.appStates.isMinimized = false;
        if (expired) {
            first({ eventName: key, payload: read() });
            jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
        }
        const write = Storage.prototype.setItem;
        let failed = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!failed && name.startsWith(`${key}:checkpoint:`)) {
                failed = true;
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        const delayed = first({ eventName: key, payload: prior });
        expect(failed).toBe(true);
        expect(read().appStates.isMinimized).toBe(false);
        const newer = read();
        newer.appStates.isMinimized = true;
        other({ eventName: key, payload: newer });
        expect(read().appStates.isMinimized).toBe(true);
        BroadcastService.getAnyMessage().next(delayed);
        expect(read().appStates.isMinimized).toBe(true);
    });

    it.each(["reset", "replacement"])("recovers a failed %s checkpoint after an older tab overwrites the original key", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `quota-${phase}` });
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const second = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = phase === "reset" ? undefined : { requestId: "next" };
        if (phase === "reset") {
            next.appStates.conversationState = ConversationState.Loading;
        }
        first({ eventName: key, payload: old });
        const write = Storage.prototype.setItem;
        let delayed!: ReturnType<typeof second>;
        let failed = false;
        const spy = pauseCacheWrite(key, function (name, value) {
            spy.mockImplementation(function (this: Storage, slot, item) {
                if (failed || !slot.startsWith(`${key}:checkpoint:`)) {
                    return write.call(this, slot, item);
                }
                failed = true;
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            });
            delayed = second({ eventName: key, payload: next }, old);
            write.call(this, name, value);
        });
        first({ eventName: key, payload: old });
        expect(failed).toBe(true);
        BroadcastService.getAnyMessage().next(delayed);
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        const newer = read();
        newer.domainStates.liveChatContext = { requestId: "later" };
        newer.appStates.conversationState = ConversationState.Active;
        second({ eventName: key, payload: newer }, next);
        BroadcastService.getAnyMessage().next(delayed);
        expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
    });

    it.each(["immediate", "after replacement", "after expiry"])("repairs a failed cleanup checkpoint for A with B cached (%s)", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `cleanup-quota-${phase}` });
        const stale = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const a = read();
        const b = read();
        b.domainStates.liveChatContext = { requestId: "B" };
        const c = read();
        c.domainStates.liveChatContext = { requestId: "C" };
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        other({ eventName: key, payload: b });
        clock.mockReturnValue(now + 60000);

        // Pause A after it read B, then let cleanup save B only at the original key.
        const write = Storage.prototype.setItem;
        let retry!: ReturnType<typeof other>;
        const spy = pauseCacheWrite(key, function (name, value) {
            spy.mockImplementationOnce(write).mockImplementationOnce(() => {
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            });
            retry = other({ eventName: key, payload: { domainStates: {}, appStates: {} } }, a);
            write.call(this, name, value);
        });
        stale({ eventName: key, payload: a });
        expect(read().domainStates.liveChatContext).toEqual(a.domainStates.liveChatContext);
        if (phase === "after replacement") {
            other({ eventName: key, payload: c }, b);
        } else if (phase === "after expiry") {
            clock.mockReturnValue(now + 30 * 60000 + 1);
        }
        BroadcastService.getAnyMessage().next(retry);
        const expected = phase === "after replacement" ? c : phase === "immediate" ? b : undefined;
        expect(read().domainStates.liveChatContext).toEqual(expected?.domainStates.liveChatContext);
        stale({ eventName: key, payload: a });
        expect(read().domainStates.liveChatContext).toEqual(expected?.domainStates.liveChatContext);
        if (phase === "immediate") {
            clock.mockReturnValue(now + 30 * 60000 + 1);
            expect(read().domainStates.liveChatContext).toBeUndefined();
        }
    });

    it.each(["unchanged", "updated", "recreated"])("retries a failed base write only if its slot is still available (%s)", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `base-retry-${phase}` });
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const prior = read();
        prior.domainStates.customContext = { topic: "initial" };
        first({ eventName: key, payload: prior });
        prior.domainStates.customContext = { topic: "retry" };
        const write = Storage.prototype.setItem;
        let failed = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!failed && name === key) {
                failed = true;
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        const delayed = first({ eventName: key, payload: prior });
        expect(failed).toBe(true);
        expect(read().domainStates.customContext).toEqual({ topic: "initial" });
        if (phase !== "unchanged") {
            const newer = read();
            newer.domainStates.customContext = { topic: "newer" };
            if (phase === "recreated") {
                defaultClientDataStoreProvider(30).removeData(key);
            }
            other({ eventName: key, payload: newer });
        }
        BroadcastService.getAnyMessage().next(delayed);
        expect(read().domainStates.customContext).toEqual({ topic: phase === "unchanged" ? "retry" : "newer" });
    });

    it.each(["empty", "expired"].flatMap(slot =>
        ["refresh", "base only", "remove", "replace", "remove before retry"].map(action => ({ slot, action }))
    ))("keeps a second tab's update across a failed base write ($slot, $action)", ({ slot, action }) => {
        const key = `adopted-${slot}-${action}`;
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const original = { domainStates: { liveChatContext }, appStates: { conversationState: ConversationState.Active } };
        const refresh = { ...original, appStates: { ...original.appStates, isMinimized: true } };
        const replacement = { ...original, domainStates: { liveChatContext: { requestId: "replacement" } } };
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now - 31 * 60000);
        if (slot === "expired") {
            save({ eventName: key, payload: original });
        }
        clock.mockReturnValue(now);
        const write = Storage.prototype.setItem;
        let beforeRollback: unknown;
        const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (name !== key) {
                return write.call(this, name, value);
            }
            spy.mockImplementation(function (this: Storage, slotName, data) {
                if (action === "base only" && slotName.startsWith(`${key}:checkpoint:`)) {
                    throw new DOMException("Quota exceeded", "QuotaExceededError");
                }
                write.call(this, slotName, data);
            });
            clock.mockReturnValue(now + 60000);
            other({ eventName: key, payload: refresh });
            beforeRollback = store.getData(key);
            if (action === "remove") {
                store.removeData(key);
            } else if (action === "replace") {
                other({ eventName: key, payload: replacement });
            }
            throw new DOMException("Quota exceeded", "QuotaExceededError");
        });
        const delayed = save({ eventName: key, payload: original });
        expect(beforeRollback).toBe(JSON.stringify(refresh));
        const expected = action === "remove" ? undefined : action === "replace" ? replacement : refresh;
        expect(store.getData(key) ?? undefined).toBe(JSON.stringify(expected));
        if (action === "remove before retry") {
            store.removeData(key);
        }
        BroadcastService.getAnyMessage().next(delayed);
        const afterRetry = action === "remove before retry" ? undefined : expected;
        expect(store.getData(key) ?? undefined).toBe(JSON.stringify(afterRetry));
        clock.mockReturnValue(now + 31 * 60000);
        expect(store.getData(key) ?? undefined).toBe(JSON.stringify(afterRetry));
        clock.mockReturnValue(now + 31 * 60000 + 1);
        expect(store.getData(key)).toBeFalsy();
    });

    it.each(["generation", "base"])("retries a failed %s write when the broadcast reaches storage", phase => {
        const key = "quota-restore";
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const payload = { domainStates: { liveChatContext }, appStates: { conversationState: ConversationState.Active } };
        const write = Storage.prototype.setItem;
        let failed = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!failed && (phase === "base" ? name === key : name.startsWith(`${key}:generation:`))) {
                failed = true;
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        const event = save({ eventName: key, payload });
        expect(failed).toBe(true);
        expect(localStorage.length).toBe(0);
        BroadcastService.getAnyMessage().next(event);
        expect(defaultClientDataStoreProvider(30).getData(key)).toBe(JSON.stringify(payload));
    });

    it.each([
        { phase: "generation", replace: true }, { phase: "generation", replace: false },
        { phase: "checkpoint", replace: true }, { phase: "base", replace: true },
        { phase: "checkpoint", replace: false }, { phase: "base", replace: false },
        { phase: "checkpoint", replace: true, discard: true }
    ])("ignores a writer that resumes across cache removal (%j)", ({ phase, replace, discard }) => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `remove-${phase}-${replace}-${discard}` });
        const store = defaultClientDataStoreProvider(30);
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        if (phase !== "generation") {
            first({ eventName: key, payload: old });
        }
        const write = Storage.prototype.setItem;
        let interrupted = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!interrupted && (phase === "base" ? name === key : name.startsWith(`${key}:${phase}:`))) {
                interrupted = true;
                store.removeData(key);
                if (replace) {
                    other({ eventName: key, payload: next });
                }
            }
            write.call(this, name, value);
        });
        const event = discard
            ? first({ eventName: key, payload: { domainStates: {}, appStates: {} } }, next)
            : first({ eventName: key, payload: old });
        expect(interrupted).toBe(true);
        const expected = replace ? next.domainStates.liveChatContext : undefined;
        expect(read().domainStates.liveChatContext).toEqual(expected);
        if (!replace) {
            expect(localStorage.length).toBe(0);
        }
        BroadcastService.getAnyMessage().next(event);
        expect(read().domainStates.liveChatContext).toEqual(expected);
        other({ eventName: key, payload: next });
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        store.removeData(key);
        expect(localStorage.length).toBe(0);
    });

    it.each(["old", "new"].flatMap(paused =>
        ["base", "generation"].map(slot => ({ paused, slot }))
    ))("keeps the replacement when the $paused chat resumes a legacy upgrade at the $slot write", ({ paused, slot }) => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `upgrade-${paused}-${slot}` });
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        const write = Storage.prototype.setItem;
        let interrupted = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!interrupted && (slot === "base" ? name === key : name.startsWith(`${key}:generation:`))) {
                interrupted = true;
                other({ eventName: key, payload: paused === "old" ? next : old });
            }
            write.call(this, name, value);
        });
        first({ eventName: key, payload: paused === "old" ? old : next });
        expect(interrupted).toBe(true);
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        next.appStates.isMinimized = true;
        other({ eventName: key, payload: next });
        expect(read().appStates.isMinimized).toBe(true);
    });

    it.each(["removal", "replacement", "recreate", "retry registration", "retry base"])("does not retry a legacy replacement across %s", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `upgrade-interrupt-${phase}` });
        const store = defaultClientDataStoreProvider(30);
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const a = read();
        const b = read();
        b.domainStates.liveChatContext = { requestId: "B" };
        const c = read();
        c.domainStates.liveChatContext = { requestId: "C" };
        const write = Storage.prototype.setItem;
        let interrupted = false;
        const spy = pauseCacheWrite(key, function (name, value) {
            if (phase === "removal" || phase === "recreate") {
                store.removeData(key);
            }
            if (phase !== "removal") {
                save({ eventName: key, payload: phase === "replacement" ? c : a });
            }
            if (phase.startsWith("retry")) {
                spy.mockImplementation(function (this: Storage, slot, item) {
                    if (!interrupted && (phase === "retry base" ? slot === key : slot.startsWith(`${key}:generation:`))) {
                        interrupted = true;
                        store.removeData(key);
                    }
                    write.call(this, slot, item);
                });
            }
            write.call(this, name, value);
        });
        const event = save({ eventName: key, payload: b });
        expect(interrupted).toBe(phase.startsWith("retry"));
        BroadcastService.getAnyMessage().next(event);
        const expected = phase === "replacement" ? c : phase === "recreate" ? a : undefined;
        expect(store.getData(key) ?? undefined).toBe(JSON.stringify(expected));
    });

    it("keeps a matching close when another tab upgrades the same legacy chat first", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "upgrade-close" });
        const close = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const write = Storage.prototype.setItem;
        jest.spyOn(Storage.prototype, "setItem").mockImplementationOnce(function (this: Storage, name, value) {
            other({ eventName: key, payload: old });
            write.call(this, name, value);
        });
        const event = close({ eventName: key, payload: { domainStates: {}, appStates: {} } }, old);
        expect(read().domainStates.liveChatContext).toBeUndefined();
        BroadcastService.getAnyMessage().next(event);
        other({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    it.each(["removal", "same expiry", "unchanged"])("guards a delayed failed legacy upgrade after %s", phase => {
        jest.spyOn(Date, "now").mockReturnValue(Date.now());
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `upgrade-quota-${phase}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const prior = read();
        prior.domainStates.customContext = { topic: "delayed" };
        const blocked = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("Quota exceeded", "QuotaExceededError");
        });
        const event = save({ eventName: key, payload: prior });
        expect(event.retryCheckpoint).toBeDefined();
        blocked.mockRestore();
        if (phase === "removal") {
            store.removeData(key);
        } else if (phase === "same expiry") {
            const newer = read();
            newer.domainStates.customContext = { topic: "latest" };
            store.setData(key, JSON.stringify(newer));
        }
        BroadcastService.getAnyMessage().next(event);
        if (phase === "removal") {
            expect(read().domainStates.liveChatContext).toBeUndefined();
        } else {
            expect(read().domainStates.customContext).toEqual({ topic: phase === "same expiry" ? "latest" : "delayed" });
        }
    });

    it("does not restore a failed checkpoint after the cache is cleared and a new chat starts", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "cleared-retry" });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        save({ eventName: key, payload: old });
        const write = Storage.prototype.setItem;
        let failed = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!failed && name.startsWith(`${key}:checkpoint:`)) {
                failed = true;
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        const delayed = save({ eventName: key, payload: old });
        expect(failed).toBe(true);
        defaultClientDataStoreProvider(30).removeData(key);
        save({ eventName: key, payload: next });
        BroadcastService.getAnyMessage().next(delayed);
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
    });

    it.each(["token", "reconnect"])("rejects a delayed %s-only snapshot after discarding a full context", identity => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { popoutReconnectId: "old" });
        const old = read();
        const partial = read();
        partial.domainStates.liveChatContext = undefined;
        partial.domainStates.chatToken = identity === "token" ? liveChatContext.chatToken : undefined;
        partial.appStates.reconnectId = identity === "reconnect" ? "old" : undefined;
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        replacement.appStates.reconnectId = undefined;
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: replacement }, old);
        BroadcastService.getAnyMessage().next({ eventName: key, payload: partial });
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
    });

    it.each([
        { phase: "update", prior: false }, { phase: "cleanup", prior: false },
        { phase: "update", prior: true }, { phase: "cleanup", prior: true }
    ])("keeps the discard for A and the concurrent update to B (%j)", ({ phase, prior }) => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const newer = read();
        newer.domainStates.liveChatContext = { requestId: "new" };
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const second = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const previous = read();
        previous.domainStates.liveChatContext = { requestId: "previous" };
        first({ eventName: key, payload: newer }, prior ? previous : undefined);
        newer.appStates.isMinimized = true;
        const cleanup = { eventName: key, payload: { domainStates: {}, appStates: {} } };
        const update = { eventName: key, payload: newer };
        const write = Storage.prototype.setItem;
        pauseCacheWrite(key, function (name, value) {
            if (phase === "update") {
                second(update);
            } else {
                second(cleanup, old);
            }
            write.call(this, name, value);
        });
        if (phase === "update") {
            first(cleanup, old);
        } else {
            first(update);
        }
        expect(read().appStates.isMinimized).toBe(true);
        BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
    });

    it("rejects a late request for a discarded token-only chat", () => {
        const { key, read } = setup(false, ConversationState.Active, undefined, { widgetId: "late-request", popoutReconnectId: "R" });
        const token = read();
        token.domainStates.chatToken = liveChatContext.chatToken;
        const complete = read();
        complete.domainStates.liveChatContext = liveChatContext;
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: token });
        save({ eventName: key, payload: { domainStates: {}, appStates: {} } }, token);
        save({ eventName: key, payload: complete });
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    it.each(["before", "checkpoint"])("restores a distinct chat that shares a discarded alias (%s)", async phase => {
        const { key, read, props, sdk } = setup(false, ConversationState.Active, liveChatContext, {
            widgetId: `shared-discard-${phase}`, popoutReconnectId: "R"
        });
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: old });
        const replace = () => save({ eventName: key, payload: next });
        if (phase === "before") {
            replace();
        } else {
            const write = Storage.prototype.setItem;
            pauseCacheWrite(key, function (name, value) {
                replace();
                write.call(this, name, value);
            });
        }
        save({ eventName: key, payload: { domainStates: {}, appStates: {} } }, old);
        if (phase === "checkpoint") {
            expect(JSON.parse(localStorage.getItem(key) ?? "{}").ids).toEqual([]);
        }
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext: next.domainStates.liveChatContext });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "R" }));
    });

    it.each(["cleanup", "update"])("keeps C when a late %s for B resumes after replacement", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `late-${phase}` });
        const a = read();
        const b = read();
        b.domainStates.liveChatContext = { requestId: "B" };
        const c = read();
        c.domainStates.liveChatContext = { requestId: "C" };
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const cleanup = { eventName: key, payload: { domainStates: {}, appStates: {} } };
        const update = { eventName: key, payload: b };
        first(update);
        b.appStates.isMinimized = true;
        const write = Storage.prototype.setItem;
        let replaced = false;
        const spy = pauseCacheWrite(key, function (name, value) {
            if (phase === "cleanup") {
                other(update);
            } else {
                other(cleanup, a);
            }
            // Pause the original writer again, after it selected B but before its second write.
            spy.mockImplementationOnce(function (this: Storage, nextName, nextValue) {
                other({ eventName: key, payload: c }, b);
                replaced = true;
                write.call(this, nextName, nextValue);
            });
            write.call(this, name, value);
        });
        if (phase === "cleanup") {
            first(cleanup, a);
        } else {
            first(update);
        }
        expect(replaced).toBe(true);
        expect(read().domainStates.liveChatContext).toEqual(c.domainStates.liveChatContext);
        for (const payload of [a, b]) {
            BroadcastService.getAnyMessage().next({ eventName: key, payload });
            expect(read().domainStates.liveChatContext).toEqual(c.domainStates.liveChatContext);
        }
        other(cleanup, c);
        expect(read().domainStates.liveChatContext).toBeUndefined();
        first({ eventName: key, payload: c });
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    it.each(["removal", "expiry", "another replacement", "replacement before registration", "close after publication"])(
        "keeps a distinct chat that starts its write across cleanup (%s)", phase => {
            const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `publish-${phase}` });
            const store = defaultClientDataStoreProvider(30);
            const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
            const a = read();
            const b = read();
            b.domainStates.liveChatContext = { requestId: "B" };
            const c = read();
            c.domainStates.liveChatContext = { requestId: "C" };
            save({ eventName: key, payload: a });
            if (phase === "expiry") {
                jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
            }
            const write = Storage.prototype.setItem;
            let interrupted = false;
            jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
                if (!interrupted && (phase === "replacement before registration" ? name.startsWith(`${key}:generation:`) : name === key)) {
                    interrupted = true;
                    if (phase === "close after publication") {
                        write.call(this, name, value);
                        store.removeData(key);
                        return;
                    }
                    if (phase === "expiry") {
                        store.getData(key);
                    } else {
                        store.removeData(key);
                    }
                    if (phase === "another replacement" || phase === "replacement before registration") {
                        save({ eventName: key, payload: c });
                    }
                }
                write.call(this, name, value);
            });
            const event = save({ eventName: key, payload: b });
            expect(interrupted).toBe(true);
            const expected = phase.includes("replacement") ? c : phase === "close after publication" ? undefined : b;
            expect(read().domainStates.liveChatContext).toEqual(expected?.domainStates.liveChatContext);
            BroadcastService.getAnyMessage().next(event);
            expect(read().domainStates.liveChatContext).toEqual(expected?.domainStates.liveChatContext);
        }
    );

    it.each(["first", "refresh", "legacy upgrade"])("honors legacy base removal after a completed %s write", async phase => {
        const { key, read, sdk, props } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `legacy-delete-${phase}` });
        const saved = read();
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        if (phase !== "legacy upgrade") {
            localStorage.removeItem(key);
        }
        save({ eventName: key, payload: saved });
        if (phase === "refresh") {
            saved.appStates.isMinimized = true;
            save({ eventName: key, payload: saved });
        }
        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
        localStorage.removeItem(key);
        expect(defaultClientDataStoreProvider(30).getData(key)).toBeFalsy();
        expect(Object.keys(localStorage).filter(name => name.startsWith(key))).toEqual([]);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).not.toHaveBeenCalled();
        expect(sdk.startChat).not.toHaveBeenCalled();
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
        const next = read();
        next.appStates.conversationState = ConversationState.Active;
        next.domainStates.liveChatContext = { requestId: "next" };
        save({ eventName: key, payload: next });
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
    });

    it("preserves an unmarked checkpoint from an older writer before its base is visible", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "unmarked-first" });
        const saved = read();
        localStorage.removeItem(key);
        const expiry = Date.now() + 60000;
        localStorage.setItem(`${key}:generation:older`, String(expiry));
        localStorage.setItem(`${key}:checkpoint:older`, JSON.stringify({
            generation: "older", revision: 1, expiry, ids: chatKeys(saved), data: JSON.stringify(saved)
        }));
        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
    });

    it.each(["publish", "withdraw", "publish after legacy removal"])("defers a reload before the first checkpoint until the writer can %s", async phase => {
        const { key, read, props, sdk, post } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `first-${phase}` });
        const saved = read();
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        if (phase === "publish after legacy removal") {
            save({ eventName: key, payload: saved });
            saved.domainStates.liveChatContext = { requestId: "next" };
        }
        localStorage.removeItem(key);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        const write = Storage.prototype.setItem;
        let reservation: string | undefined;
        let mounted = false;
        jest.useFakeTimers();
        try {
            const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
                if (name.startsWith(`${key}:writer:`)) {
                    reservation = name;
                }
                if (!mounted && name.startsWith(`${key}:checkpoint:`)) {
                    mounted = true;
                    render(<LiveChatWidget {...props} />);
                    act(() => { jest.advanceTimersByTime(50); });
                }
                if (phase === "withdraw" && (name === key || name.startsWith(`${key}:checkpoint:`))) {
                    throw new DOMException("Quota exceeded", "QuotaExceededError");
                }
                write.call(this, name, value);
            });
            save({ eventName: key, payload: saved });
            spy.mockRestore();
            expect(mounted).toBe(true);
            expect(reservation).toBeDefined();
            expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ eventName: key }));
            act(() => { window.dispatchEvent(new StorageEvent("storage", { key: reservation })); });
            await act(async () => { jest.advanceTimersByTime(50); });
            if (phase !== "withdraw") {
                expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: saved.domainStates.liveChatContext }));
            } else {
                expect(sdk.startChat).not.toHaveBeenCalled();
                expect(post).toHaveBeenCalledWith(expect.objectContaining({ eventName: key }));
                expect(read().appStates.conversationState).toBe(ConversationState.Closed);
            }
        } finally {
            jest.useRealTimers();
        }
    });

    it("reads a first checkpoint while its base write is paused", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "paused-first" });
        const saved = read();
        localStorage.removeItem(key);
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const write = Storage.prototype.setItem;
        let during: ReturnType<typeof read> | undefined;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (name === key && !during) {
                during = read();
            }
            write.call(this, name, value);
        });
        save({ eventName: key, payload: saved });
        expect(during?.domainStates.liveChatContext).toEqual(liveChatContext);
        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
    });

    it.each(["during", "after"])("rejects a checkpoint for A published %s removal of its base", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `late-checkpoint-${phase}` });
        const store = defaultClientDataStoreProvider(30);
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const a = read();
        save({ eventName: key, payload: a });
        const write = Storage.prototype.setItem;
        const remove = Storage.prototype.removeItem;
        let published = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (name.startsWith(`${key}:checkpoint:`) && !published) {
                const publish = () => {
                    write.call(this, name, value);
                    published = true;
                };
                jest.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, slot) {
                    remove.call(this, slot);
                    if (slot === key && phase === "during") {
                        publish();
                    }
                });
                store.removeData(key);
                if (phase === "after") {
                    publish();
                }
                return;
            }
            write.call(this, name, value);
        });
        const event = save({ eventName: key, payload: a });
        expect(published).toBe(true);
        expect(read().domainStates.liveChatContext).toBeUndefined();
        BroadcastService.getAnyMessage().next(event);
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    it.each(["none", "close", "replacement"])("keeps a replacement whose checkpoint follows expiry cleanup (later action: %s)", action => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `split-expiry-${action}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const a = read();
        const b = read();
        b.domainStates.liveChatContext = { requestId: "B" };
        const c = read();
        c.domainStates.liveChatContext = { requestId: "C" };
        save({ eventName: key, payload: a });
        jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
        const write = Storage.prototype.setItem;
        const remove = Storage.prototype.removeItem;
        let publish: (() => void) | undefined;
        jest.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(function (this: Storage, slot) {
            jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
                if (!publish && name.startsWith(`${key}:checkpoint:`)) {
                    publish = () => write.call(this, name, value);
                    return;
                }
                write.call(this, name, value);
            });
            save({ eventName: key, payload: b }, a);
            remove.call(this, slot);
        });
        const first = store.getData(key);
        expect(publish).toBeDefined();
        if (action === "close") {
            store.removeData(key);
        } else if (action === "replacement") {
            save({ eventName: key, payload: c }, b);
        }
        publish?.();
        const expected = action === "close" ? undefined : action === "replacement" ? c : b;
        expect(read().domainStates.liveChatContext).toEqual(expected?.domainStates.liveChatContext);
        expect(first).toBe(JSON.stringify(b));
    });

    it.each(["live", "expired"])("rechecks a %s legacy replacement during expiry cleanup", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `legacy-expiry-${phase}` });
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new" };
        registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: read() });
        const now = Date.now() + 31 * 60000;
        jest.spyOn(Date, "now").mockReturnValue(now);
        const remove = Storage.prototype.removeItem;
        let replaced = false;
        jest.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, name) {
            remove.call(this, name);
            if (name.startsWith(`${key}:checkpoint:`)) {
                replaced = true;
                this.setItem(key, JSON.stringify({ data: JSON.stringify(replacement), expiry: phase === "live" ? now : now - 1 }));
            }
        });
        const store = defaultClientDataStoreProvider(30);
        const first = store.getData(key);
        expect(replaced).toBe(true);
        expect(first).toBe(phase === "live" ? JSON.stringify(replacement) : null);
        expect(read().domainStates.liveChatContext).toEqual(phase === "live" ? replacement.domainStates.liveChatContext : undefined);
        store.removeData(key);
        expect(localStorage.getItem(key)).toBeNull();
    });

    it.each(["replacement", "refresh"])("reads a %s published just before expiry deletes the base", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `base-delete-${phase}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const next = read();
        if (phase === "replacement") {
            next.domainStates.liveChatContext = { requestId: "B" };
        }
        next.appStates.isMinimized = true;
        save({ eventName: key, payload: read() });
        jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
        const remove = Storage.prototype.removeItem;
        const write = Storage.prototype.setItem;
        let baseWritten = false;
        let publish: (() => void) | undefined;
        jest.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, slot) {
            if (slot === key && !baseWritten) {
                jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
                    if (baseWritten && name.startsWith(`${key}:checkpoint:`)) {
                        publish = () => write.call(this, name, value);
                        return;
                    }
                    write.call(this, name, value);
                    if (name === key) {
                        baseWritten = true;
                    }
                });
                save({ eventName: key, payload: next });
            }
            remove.call(this, slot);
        });
        const first = store.getData(key);
        expect(baseWritten).toBe(true);
        publish?.();
        expect(store.getData(key)).toBe(JSON.stringify(next));
        expect(first).toBe(JSON.stringify(next));
    });

    it.each(["expiry", "removal"])("handles a same-chat refresh just before generation removal (%s)", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `renew-${phase}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const next = read();
        save({ eventName: key, payload: next });
        next.appStates.isMinimized = true;
        if (phase === "expiry") {
            jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
        }
        const remove = Storage.prototype.removeItem;
        let refreshed = false;
        jest.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(function (this: Storage, slot) {
            save({ eventName: key, payload: next });
            refreshed = true;
            remove.call(this, slot);
        });
        const first = phase === "expiry" ? store.getData(key) : store.removeData(key);
        expect(refreshed).toBe(true);
        if (phase === "expiry") {
            expect(first).toBe(JSON.stringify(next));
            expect(read().appStates.isMinimized).toBe(true);
        } else {
            expect(read().domainStates.liveChatContext).toBeUndefined();
        }
    });

    it.each(["base", "reservation", "generation"].flatMap(pause =>
        ["expiry", "removal", "replacement", "expiry then removal", "expiry then replacement"].map(phase => ({ pause, phase }))
    ))("resumes a same-chat refresh paused before the $pause write after $phase", ({ pause, phase }) => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `pending-renewal-${pause}-${phase}` });
        const store = defaultClientDataStoreProvider(30);
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const next = read();
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "B" };
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        save({ eventName: key, payload: next });
        next.appStates.isMinimized = true;
        const startMinute = pause === "generation" ? 31 : 29;
        clock.mockReturnValue(now + startMinute * 60000);
        const write = Storage.prototype.setItem;
        let paused = false;
        let duringCleanup: unknown;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            const target = pause === "generation" ? name.startsWith(`${key}:generation:`) :
                pause === "reservation" ? name.includes(":renewal:") : name === key;
            if (!paused && target) {
                paused = true;
                clock.mockReturnValue(now + (startMinute + 2) * 60000);
                if (phase.startsWith("expiry")) {
                    duringCleanup = store.getData(key);
                }
                if (phase.endsWith("removal")) {
                    store.removeData(key);
                } else if (phase.endsWith("replacement")) {
                    save({ eventName: key, payload: replacement });
                }
            }
            write.call(this, name, value);
        });
        const event = save({ eventName: key, payload: next });
        expect(paused).toBe(true);
        expect(duringCleanup).toBeFalsy();
        const expected = phase === "expiry" ? next : phase.endsWith("replacement") ? replacement : undefined;
        expect(store.getData(key) ?? undefined).toBe(JSON.stringify(expected));
        BroadcastService.getAnyMessage().next(event);
        expect(store.getData(key) ?? undefined).toBe(JSON.stringify(expected));
        if (phase === "expiry") {
            const deadline = now + (startMinute + 30) * 60000;
            clock.mockReturnValue(deadline);
            expect(store.getData(key)).toBe(JSON.stringify(next));
            clock.mockReturnValue(deadline + 1);
            expect(store.getData(key)).toBeFalsy();
            expect(Object.keys(localStorage).filter(name => name.startsWith(key))).toEqual([]);
        }
    });

    it("preserves a refresh announced after expiry selected the old generation for removal", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "before-announcement" });
        const store = defaultClientDataStoreProvider(30);
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const next = read();
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        save({ eventName: key, payload: next });
        next.appStates.isMinimized = true;
        clock.mockReturnValue(now + 31 * 60000);
        const remove = Storage.prototype.removeItem;
        let announced = false;
        jest.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(function (this: Storage, name) {
            // Resume a writer that captured minute 29 but did not announce itself until minute 31.
            clock.mockReturnValueOnce(now + 29 * 60000);
            const write = Storage.prototype.setItem;
            jest.spyOn(Storage.prototype, "setItem").mockImplementationOnce(function (this: Storage, slot, value) {
                announced = slot.startsWith(`${key}:writer:`) && Number(value) === now + 59 * 60000;
                write.call(this, slot, value);
            });
            save({ eventName: key, payload: next });
            remove.call(this, name);
        });
        const first = store.getData(key);
        expect(announced).toBe(true);
        expect(first).toBe(JSON.stringify(next));
        expect(store.getData(key)).toBe(JSON.stringify(next));
        clock.mockReturnValue(now + 59 * 60000);
        expect(store.getData(key)).toBe(JSON.stringify(next));
        clock.mockReturnValue(now + 59 * 60000 + 1);
        expect(store.getData(key)).toBeFalsy();
    });

    it("cancels a refresh when explicit removal interrupts its initial cache read", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "removed-during-read" });
        const store = defaultClientDataStoreProvider(30);
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const next = read();
        save({ eventName: key, payload: next });
        next.appStates.isMinimized = true;
        const get = Storage.prototype.getItem;
        let removed = false;
        jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
            if (!removed && name === key) {
                removed = true;
                store.removeData(key);
            }
            return get.call(this, name);
        });
        const event = save({ eventName: key, payload: next });
        expect(removed).toBe(true);
        BroadcastService.getAnyMessage().next(event);
        expect(store.getData(key)).toBeFalsy();
        expect(Object.keys(localStorage).filter(name => name.startsWith(key))).toEqual([]);
    });

    const quotaPhases = ["reset", "compact", "replacement", "removal", "compact replacement", "compact removal", "upgrade"];
    it.each(quotaPhases)("handles a legacy sign-out when quota blocks new keys during %s", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `legacy-full-${phase}`, signedOut: true });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const reset = read();
        reset.domainStates.liveChatContext = undefined;
        reset.appStates.isUserAuthenticated = false;
        reset.appStates.conversationState = ConversationState.Loading;
        const newer = read();
        newer.domainStates.liveChatContext = { requestId: "new" };
        const store = defaultClientDataStoreProvider(30);
        const write = Storage.prototype.setItem;
        let blocked = false;
        let compact = false;
        let upgrading = false;
        const originalSize = localStorage.getItem(key)?.length ?? 0;
        const interrupt = () => {
            if (phase.endsWith("replacement")) {
                const data = JSON.stringify({ ...newer, domainStates: { liveChatContext: newer.domainStates.liveChatContext } });
                write.call(localStorage, key, JSON.stringify({ data, expiry: Date.now() + 60000 }));
            } else if (phase.endsWith("removal")) {
                store.removeData(key);
            } else if (phase === "upgrade") {
                upgrading = true;
                save({ eventName: key, payload: old });
                upgrading = false;
            }
        };
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!upgrading && this.getItem(name) === null) {
                if (!blocked && !phase.startsWith("compact")) {
                    interrupt();
                }
                blocked = true;
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            if (phase.startsWith("compact") && value.length > originalSize) {
                if (!compact) {
                    interrupt();
                }
                compact = true;
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        const event = save({ eventName: key, payload: reset }, old);
        BroadcastService.getAnyMessage().next(event);
        expect(blocked).toBe(true);
        expect(compact).toBe(phase.startsWith("compact"));
        if (phase.endsWith("removal")) {
            expect(localStorage.getItem(key)).toBeNull();
            return;
        }
        const expected = phase.endsWith("replacement") ? newer : reset;
        expect(read().domainStates.liveChatContext).toEqual(expected.domainStates.liveChatContext);
        expect(read().appStates.isUserAuthenticated).toBe(expected.appStates.isUserAuthenticated);
        if (phase === "reset") {
            expect(read().appStates.conversationState).toBe(ConversationState.Loading);
        }
        jest.restoreAllMocks();
        BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toEqual(expected.domainStates.liveChatContext);
    });

    it("keeps a replacement that commits between the quota fallback read and reset write", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "quota-publish", signedOut: true });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const newer = read();
        newer.domainStates.liveChatContext = { requestId: "new" };
        const write = Storage.prototype.setItem;
        const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (name !== key) {
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            spy.mockRestore();
            other({ eventName: key, payload: newer });
            write.call(this, name, value);
        });
        const reset = { eventName: key, payload: { domainStates: {}, appStates: { isUserAuthenticated: false } } };
        BroadcastService.getAnyMessage().next(save(reset, old));
        expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
        other({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
        defaultClientDataStoreProvider(30).removeData(key);
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    it.each(["legacy", "upgraded"])("refreshes the %s base when quota blocks new storage keys", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `renewal-quota-${phase}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const next = read();
        if (phase === "upgraded") {
            save({ eventName: key, payload: next });
        }
        next.appStates.isMinimized = true;
        jest.spyOn(Date, "now").mockReturnValue(Date.now() + 60000);
        const write = Storage.prototype.setItem;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (this.getItem(name) === null) {
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        const event = save({ eventName: key, payload: next });
        BroadcastService.getAnyMessage().next(event);
        expect(read().appStates.isMinimized).toBe(true);
    });

    it("releases superseded generation markers when the replacement expires", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "expired-chain" });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        save({ eventName: key, payload: read() });
        save({ eventName: key, payload: next });
        jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
        expect(defaultClientDataStoreProvider(30).getData(key)).toBeNull();
        expect(Object.keys(localStorage).filter(name => name.startsWith(key))).toEqual([]);
    });

    it.each(["expiry", "removal"])("handles a replacement registered before %s reads the old base", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `registered-${phase}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        save({ eventName: key, payload: read() });
        jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
        const write = Storage.prototype.setItem;
        const get = Storage.prototype.getItem;
        const oldBase = get.call(localStorage, key);
        let first: unknown;
        let copies = 0;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (name === key || name.startsWith(`${key}:checkpoint:`)) {
                copies++;
            }
            if (copies === 2) {
                if (phase === "expiry") {
                    // The reader saw A after B registered. Resume it between B's two writes.
                    const spy = jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, slot) {
                        if (slot === key) {
                            spy.mockRestore();
                            return oldBase;
                        }
                        return get.call(this, slot);
                    });
                    first = store.getData(key);
                } else {
                    store.removeData(key);
                }
            }
            write.call(this, name, value);
        });
        save({ eventName: key, payload: next });
        expect(copies).toBe(2);
        expect(read().domainStates.liveChatContext).toEqual(phase === "expiry" ? next.domainStates.liveChatContext : undefined);
        if (phase === "expiry") {
            expect(first).toBe(JSON.stringify(next));
        }
    });

    it.each(["expiry", "removal"])("preserves a replacement saved during %s of a matching chat", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `remove-${phase}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        save({ eventName: key, payload: old });
        const remove = Storage.prototype.removeItem;
        jest.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(function (this: Storage, name) {
            save({ eventName: key, payload: next }, old);
            remove.call(this, name);
        });
        if (phase === "expiry") {
            jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
            expect(store.getData(key)).toBe(JSON.stringify(next));
        } else {
            store.removeData(key);
        }
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        store.removeData(key);
        expect(store.getData(key)).toBeFalsy();
    });

    it.each(["base", "checkpoint"])("keeps distinct discard expiries when two cleanups overlap at the %s write", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const reconnect = read();
        reconnect.domainStates.liveChatContext = undefined;
        reconnect.appStates.reconnectId = "previous";
        const current = read();
        current.domainStates.liveChatContext = { requestId: "current" };
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const second = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        first({ eventName: key, payload: current });
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        const cleanup = { eventName: key, payload: { domainStates: {}, appStates: {} } };
        const write = Storage.prototype.setItem;
        let interrupted = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!interrupted && (phase === "base" ? name === key : name.startsWith(`${key}:checkpoint:`))) {
                interrupted = true;
                clock.mockReturnValue(now + 60000);
                second(cleanup, reconnect);
            }
            write.call(this, name, value);
        });
        first(cleanup, old);
        expect(interrupted).toBe(true);
        const replay = () => {
            first({ eventName: key, payload: old });
            second({ eventName: key, payload: reconnect });
            return read().domainStates.liveChatContext;
        };
        expect(replay()).toEqual(current.domainStates.liveChatContext);
        clock.mockReturnValue(now + 30 * 60000 + 1);
        expect(replay()).toEqual(liveChatContext);
        clock.mockReturnValue(now + 31 * 60000 + 1);
        expect(replay()).toBeUndefined();
        expect(read().appStates.reconnectId).toBe("previous");
    });

    it.each(["base", "checkpoint"])("preserves a replacement when another tab interrupts a reset at the %s write", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const reset = read();
        reset.domainStates.liveChatContext = undefined;
        reset.appStates.conversationState = ConversationState.Loading;
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new" };
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const write = Storage.prototype.setItem;
        let interrupted = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!interrupted && (phase === "base" ? name === key : name.startsWith(`${key}:checkpoint:`))) {
                interrupted = true;
                other({ eventName: key, payload: reset }, old);
                other({ eventName: key, payload: replacement }, old);
            }
            write.call(this, name, value);
        });
        first({ eventName: key, payload: reset }, old);
        expect(interrupted).toBe(true);
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
    });

    it("preserves a legacy writer's new chat on a late reset for the previous chat", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new" };
        localStorage.setItem(key, JSON.stringify({ expiry: Date.now() + 60000, data: JSON.stringify(replacement) }));
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const reset = read();
        reset.domainStates.liveChatContext = undefined;
        reset.appStates.conversationState = ConversationState.Loading;
        save({ eventName: key, payload: reset }, old);
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
    });

    it("keeps a replacement readable by a legacy bundle after sign-out", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new" };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: replacement }, old);
        const legacy = JSON.parse(localStorage.getItem(key) ?? "null");
        expect(legacy?.expiry).toBeGreaterThan(Date.now());
        expect(JSON.parse(legacy.data).domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        replacement.appStates.isMinimized = true;
        localStorage.setItem(key, JSON.stringify({ expiry: legacy.expiry, data: JSON.stringify(replacement) }));
        expect(read().appStates.isMinimized).toBe(true);
    });

    it.each(["previous", "current", "new"])("selects the correct chat after a legacy edit to the %s chat", async phase => {
        const { key, read, sdk, props } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `legacy-edit-${phase}` });
        const a = read();
        const b = read();
        b.domainStates.liveChatContext = { requestId: "B" };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: b });
        b.appStates.isMinimized = true;
        save({ eventName: key, payload: b });

        const legacy = phase === "previous" ? a : read();
        if (phase === "new") {
            legacy.domainStates.liveChatContext = { requestId: "C" };
        }
        legacy.appStates.unreadMessageCount++;
        localStorage.setItem(key, JSON.stringify({ data: JSON.stringify(legacy), expiry: Date.now() + 60000 }));

        const expected = phase === "previous" ? b : legacy;
        const restored = read();
        expect(restored.domainStates.liveChatContext).toEqual(expected.domainStates.liveChatContext);
        expect(restored.appStates.unreadMessageCount).toBe(expected.appStates.unreadMessageCount);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: expected.domainStates.liveChatContext }));
    });

    it("ignores an expired legacy base over a live replacement checkpoint", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "legacy-expired" });
        const old = read();
        const newer = read();
        newer.domainStates.liveChatContext = { requestId: "replacement" };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: newer });
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        localStorage.setItem(key, JSON.stringify({ data: JSON.stringify(old), expiry: now - 1 }));
        expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
        expect(read().domainStates.liveChatContext).toEqual(newer.domainStates.liveChatContext);
        clock.mockReturnValue(now + 30 * 60000 + 1);
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    function rotateCheckpoints(key: string, latest: ReturnType<typeof getLiveChatWidgetContextInitialState>, limit: number, identity: "request" | "token" | "same" = "request") {
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: latest });
        const get = Storage.prototype.getItem;
        let rotating = false;
        let rotations = 0;
        const spy = jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
            const value = get.call(this, name);
            if (!rotating && name === key && rotations < limit) {
                rotating = true;
                rotations++;
                if (identity === "same") {
                    latest.appStates.unreadMessageCount++;
                } else {
                    latest.domainStates.liveChatContext = { requestId: `chat-${rotations}`, ...(identity === "token" && { chatToken: { chatId: `other-${rotations}` } }) };
                }
                save({ eventName: key, payload: latest });
                rotating = false;
            }
            return value;
        });
        return { spy, count: () => rotations };
    }

    it.each(["button", "popout", "prechat", "prechat-popout"])("does not start a second chat while the %s cache is busy", async entry => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Closed, undefined, { widgetId: `busy-${entry}` });
        const widget = render(<LiveChatWidget {...props} />);
        const prechat = entry.startsWith("prechat");
        const inPopout = entry.endsWith("popout");
        if (prechat) {
            sdk.getPreChatSurvey.mockResolvedValueOnce(JSON.stringify({ type: "AdaptiveCard", body: [] }));
            fireEvent.click(widget.getByText("Start"));
            await widget.findByText("Submit");
        }
        const target = inPopout ? getWidgetCacheIdfromProps(props, true) : key;
        const latest = read();
        latest.appStates.conversationState = ConversationState.Active;
        latest.domainStates.liveChatContext = liveChatContext;
        const { spy, count } = rotateCheckpoints(target, latest, 100);
        const start = () => fireEvent.click(widget.getByText(prechat ? "Submit" : "Start"));
        await act(async () => { start(); });
        expect(sdk.startChat).not.toHaveBeenCalled();
        expect(count()).toBe(3);
        const popout = expect.objectContaining({ eventName: BroadcastEvent.InitiateStartChatInPopoutMode });
        expect(post).not.toHaveBeenCalledWith(popout);
        spy.mockRestore();
        await act(async () => { start(); });
        if (inPopout) {
            expect(post).toHaveBeenCalledWith(popout);
            expect(sdk.startChat).not.toHaveBeenCalled();
        } else {
            expect(sdk.startChat).toHaveBeenCalledTimes(1);
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: latest.domainStates.liveChatContext }));
        }
    });

    it.each(["busy", "stable", "popout"])("keeps the chat saved during survey lookup (%s)", async phase => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Closed, undefined, { widgetId: `late-${phase}` });
        const widget = render(<LiveChatWidget {...props} />);
        let finishSurvey!: () => void;
        sdk.getPreChatSurvey.mockReturnValueOnce(new Promise<void>(resolve => { finishSurvey = resolve; }));
        fireEvent.click(widget.getByText("Start"));
        await waitFor(() => expect(sdk.getPreChatSurvey).toHaveBeenCalled());
        const latest = read();
        latest.appStates.conversationState = ConversationState.Active;
        latest.domainStates.liveChatContext = liveChatContext;
        const target = phase === "popout" ? getWidgetCacheIdfromProps(props, true) : key;
        const { spy, count } = rotateCheckpoints(target, latest, phase === "stable" ? 0 : 100);
        post.mockClear();
        await act(async () => { finishSurvey(); });
        if (phase !== "stable") {
            expect(sdk.startChat).not.toHaveBeenCalled();
            expect(count()).toBe(3);
            expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ eventName: key }));
            spy.mockRestore();
            await act(async () => { fireEvent.click(widget.getByText("Start")); });
        }
        if (phase === "popout") {
            expect(post).toHaveBeenCalledWith(expect.objectContaining({ eventName: BroadcastEvent.InitiateStartChatInPopoutMode }));
            expect(sdk.startChat).not.toHaveBeenCalled();
        } else {
            expect(sdk.startChat).toHaveBeenCalledTimes(1);
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: latest.domainStates.liveChatContext }));
        }
    });

    it("continues to the embedded chat after a non-contention popout read failure", async () => {
        const { sdk, props, key, read } = setup(false, ConversationState.Closed, undefined, { widgetId: "popout-error" });
        const widget = render(<LiveChatWidget {...props} />);
        const saved = read();
        saved.appStates.conversationState = ConversationState.Active;
        saved.domainStates.liveChatContext = liveChatContext;
        registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: saved });
        const popout = getWidgetCacheIdfromProps(props, true);
        const get = Storage.prototype.getItem;
        const error = new Error("popout storage failed");
        const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
        jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
            if (name === popout) {
                throw error;
            }
            return get.call(this, name);
        });
        await act(async () => { fireEvent.click(widget.getByText("Start")); });
        expect(log).toHaveBeenCalledWith(error);
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
    });

    it.each([
        new DOMException("Storage unavailable", "SecurityError"), new Error("Temporary read failure")
    ])("does not publish Closed when the initial shared cache read fails once ($name)", async error => {
        const { sdk, key, props, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `initial-read-${error.name}` });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: read() });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        const get = Storage.prototype.getItem;
        const spy = jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
            if (name === key) {
                spy.mockRestore();
                throw error;
            }
            return get.call(this, name);
        });
        jest.useFakeTimers();
        try {
            render(<LiveChatWidget {...props} />);
            expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
            await act(async () => { jest.advanceTimersByTime(50); });
            expect(sdk.startChat).toHaveBeenCalledTimes(1);
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        } finally {
            jest.useRealTimers();
        }
    });

    it.each(["stable", "removed", "busy"])("defers initialization across repeated checkpoint rotations (%s)", async phase => {
        const { sdk, key, props, post, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `rotating-${phase}` });
        const latest = read();
        const { spy, count } = rotateCheckpoints(key, latest, phase === "busy" ? 100 : 3);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        jest.useFakeTimers();
        try {
            render(<LiveChatWidget {...props} />);
            expect(count()).toBe(3);
            expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ eventName: key,
                payload: expect.objectContaining({ appStates: expect.objectContaining({ conversationState: ConversationState.Closed }) }) }));
            if (phase === "removed") {
                defaultClientDataStoreProvider(30).removeData(key);
            }
            await act(async () => { jest.advanceTimersByTime(5000); });
            if (phase === "busy") {
                const attempts = count();
                expect(attempts).toBeGreaterThan(3);
                expect(attempts).toBeLessThan(100);
                await act(async () => { jest.advanceTimersByTime(60000); });
                expect(count()).toBe(attempts);
                expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ eventName: key }));
                spy.mockRestore();
                act(() => { window.dispatchEvent(new StorageEvent("storage", { key })); });
                await act(async () => { jest.advanceTimersByTime(5000); });
            }
            if (phase === "removed") {
                expect(sdk.startChat).not.toHaveBeenCalled();
                expect(read().appStates.conversationState).toBe(ConversationState.Closed);
            } else {
                expect(sdk.startChat).toHaveBeenCalledTimes(1);
                expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: latest.domainStates.liveChatContext }));
                expect(read().domainStates.liveChatContext).toEqual(latest.domainStates.liveChatContext);
            }
        } finally {
            jest.useRealTimers();
        }
    });

    it.each(["checkpoint", "base"])("reads the replacement on the first reload when a checkpoint retires during the %s read", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `retire-${phase}` });
        const first = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const second = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        first({ eventName: key, payload: old });
        const get = Storage.prototype.getItem;
        const write = Storage.prototype.setItem;
        let interrupted = false;
        let restored: ReturnType<typeof read> | undefined;
        pauseCacheWrite(key, function (name, value) {
            jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, slot) {
                if (!interrupted && (phase === "base" ? slot === key : slot.startsWith(`${key}:checkpoint:`))) {
                    interrupted = true;
                    second({ eventName: key, payload: next }, old);
                    write.call(this, name, value);
                }
                return get.call(this, slot);
            });
            restored = read();
        });
        first({ eventName: key, payload: old });
        expect(interrupted).toBe(true);
        expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        expect(restored?.domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
    });

    it("reads the replacement if its cache slot changes during reload", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new" };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const get = Storage.prototype.getItem;
        let interrupted = false;
        jest.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
            if (!interrupted && name === key) {
                interrupted = true;
                save({ eventName: key, payload: replacement }, old);
            }
            return get.call(this, name);
        });
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        expect(interrupted).toBe(true);
    });

    it.each([1, 2].flatMap(edits => [false, true].map(fail => ({ edits, fail }))))(
        "selects the committed chat after $edits edits during a replacement (base failed: $fail)", async ({ edits, fail }) => {
            const { key, read, sdk, props } = setup(false, ConversationState.Active, liveChatContext, {
                widgetId: `replacement-edits-${edits}-${fail}`
            });
            const saveA = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
            const saveB = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
            const a = read();
            const b = read();
            b.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
            saveA({ eventName: key, payload: a });

            const write = Storage.prototype.setItem;
            let paused = false;
            let during: ReturnType<typeof read> | undefined;
            let baseOnly: ReturnType<typeof read> | undefined;
            let checkpointSaved = false;
            jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
                if (!paused && name === key) {
                    paused = true;
                    for (let i = 0; i < edits; i++) {
                        a.appStates.unreadMessageCount++;
                        saveA({ eventName: key, payload: a });
                    }
                    during = read();
                    if (fail) {
                        throw new DOMException("Quota exceeded", "QuotaExceededError");
                    }
                    write.call(this, name, value);
                    baseOnly = read();
                    return;
                }
                write.call(this, name, value);
                if (baseOnly && name.startsWith(`${key}:checkpoint:`)) {
                    checkpointSaved = true;
                }
            });
            const event = saveB({ eventName: key, payload: b });
            expect(during?.domainStates.liveChatContext).toEqual(liveChatContext);
            expect(during?.appStates.unreadMessageCount).toBe(a.appStates.unreadMessageCount);
            expect(checkpointSaved).toBe(!fail);
            const committed = read();
            if (fail) {
                expect(committed.domainStates.liveChatContext).toEqual(liveChatContext);
                expect(committed.appStates.unreadMessageCount).toBe(a.appStates.unreadMessageCount);
                expect(event.retryCheckpoint).toBeDefined();
                BroadcastService.getAnyMessage().next(event);
            } else {
                expect([baseOnly?.domainStates.liveChatContext, committed.domainStates.liveChatContext])
                    .toEqual([b.domainStates.liveChatContext, b.domainStates.liveChatContext]);
            }
            const expected = fail ? a : b;
            const restored = fail ? read() : committed;
            expect(restored.domainStates.liveChatContext).toEqual(expected.domainStates.liveChatContext);
            expect(restored.appStates.unreadMessageCount).toBe(expected.appStates.unreadMessageCount);
            sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
            await act(async () => { render(<LiveChatWidget {...props} />); });
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: expected.domainStates.liveChatContext }));
        });

    it("keeps a replacement through checkpoint repair and a later edit after old writes resume", async () => {
        const { key, read, sdk, props } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "replacement-repair" });
        const saveA = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const saveB = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const a = read();
        const b = read();
        b.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        saveA({ eventName: key, payload: a });
        const write = Storage.prototype.setItem;
        let paused = false;
        let oldBase: (() => void) | undefined;
        let oldCheckpoint: (() => void) | undefined;
        const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (name === key && !paused) {
                paused = true;
                for (let i = 0; i < 2; i++) {
                    a.appStates.unreadMessageCount++;
                    saveA({ eventName: key, payload: a });
                }
                // Hold both copies of A4 until B's base is visible.
                spy.mockImplementation(function (this: Storage, slot, item) {
                    if (slot === key) {
                        oldBase = () => write.call(this, slot, item);
                    } else if (slot.startsWith(`${key}:checkpoint:`)) {
                        oldCheckpoint = () => write.call(this, slot, item);
                    } else {
                        write.call(this, slot, item);
                    }
                });
                a.appStates.unreadMessageCount++;
                saveA({ eventName: key, payload: a });
                spy.mockImplementationOnce(() => {
                    throw new DOMException("Quota exceeded", "QuotaExceededError");
                });
            }
            write.call(this, name, value);
        });
        const event = saveB({ eventName: key, payload: b });
        spy.mockRestore();
        expect(event.retryCheckpoint?.id).toBeDefined();
        expect(oldBase).toBeDefined();
        expect(oldCheckpoint).toBeDefined();
        oldBase?.();
        BroadcastService.getAnyMessage().next(event);
        expect(read().domainStates.liveChatContext).toEqual(b.domainStates.liveChatContext);
        b.appStates.isMinimized = true;
        saveB({ eventName: key, payload: b });
        oldCheckpoint?.();
        expect(read().appStates.isMinimized).toBe(true);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: b.domainStates.liveChatContext }));
    });

    it.each(["reset", "replacement"])("rejects an old write that overlaps a %s in another tab", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const write = Storage.prototype.setItem;
        pauseCacheWrite(key, function (name, value) {
            other({ eventName: key, payload: { ...old, domainStates: { ...old.domainStates, liveChatContext: undefined } } }, old);
            if (phase === "replacement") {
                other({ eventName: key, payload: replacement }, old);
            }
            write.call(this, name, value);
        });
        save({ eventName: key, payload: old });
        const expected = phase === "replacement" ? replacement.domainStates.liveChatContext : undefined;
        expect(read().domainStates.liveChatContext).toEqual(expected);
        BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toEqual(expected);
    });

    it("expires a newer chat without dropping a later discard or extending the newer chat's lifetime", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new" };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now);
        save({ eventName: key, payload: replacement });
        clock.mockReturnValue(now + 60000);
        save({ eventName: key, payload: { domainStates: {} } }, old);
        clock.mockReturnValue(now + 30 * 60000 + 1);
        expect(store.getData(key)).toBeFalsy();
        save({ eventName: key, payload: old });
        expect(store.getData(key)).toBeFalsy();
        clock.mockReturnValue(now + 31 * 60000 + 1);
        save({ eventName: key, payload: old });
        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
        store.removeData(key);
        expect(localStorage.length).toBe(0);
    });

    it("keeps the new chat when the second tab directly resets the previous chat", () => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { signedOut: true });
        const firstTab = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const secondTab = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const firstChat = read();
        const secondChat = read();
        const reset = read();
        reset.appStates.conversationState = ConversationState.Loading;
        reset.appStates.isUserAuthenticated = false;
        reset.domainStates.liveChatContext = undefined;
        const replacement = read();
        replacement.appStates.isUserAuthenticated = false;
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };

        firstTab({ eventName: key, payload: reset }, firstChat);
        firstTab({ eventName: key, payload: replacement }, firstChat);
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);

        const delayed = secondTab({ eventName: key, payload: reset }, secondChat);
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        BroadcastService.getAnyMessage().next(delayed);
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
    });

    it.each([false, true])("does not retry a failed sign-out reset over a newer chat (direct: %s)", direct => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext);
        const old = read();
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const reset = read();
        reset.domainStates.liveChatContext = undefined;
        reset.appStates.conversationState = ConversationState.Loading;
        jest.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("quota"); });
        const delayed = save({ eventName: key, payload: reset }, old);
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        if (direct) {
            save({ eventName: key, payload: replacement }, old);
        } else {
            BroadcastService.getAnyMessage().next({ eventName: key, payload: replacement });
        }
        BroadcastService.getAnyMessage().next(delayed);
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
    });

    it.each([false, true])("invalidates the saved chat before the SDK starts a fresh chat on sign-out (legacyRoot: %s)", async legacyRoot => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, { signedOut: true });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        let atStart: ReturnType<typeof read> | undefined;
        let atAdapter: ReturnType<typeof read> | undefined;
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        sdk.startChat.mockImplementationOnce(() => {
            atStart = read();
            return Promise.resolve();
        });
        sdk.createChatAdapter.mockImplementationOnce(() => {
            atAdapter = read();
            return new Promise(() => undefined);
        });
        await act(async () => { render(<LiveChatWidget {...props} />, { legacyRoot }); });
        expect(atStart?.appStates.isUserAuthenticated).toBe(false);
        expect(atStart?.appStates.conversationState).toBe(ConversationState.Loading);
        expect(atStart?.domainStates.liveChatContext).toBeUndefined();
        expect(atAdapter?.domainStates.liveChatContext).toEqual(replacement);
        expect(atAdapter?.appStates.conversationState).toBe(ConversationState.Active);
    });

    it.each(["removed", "newer legacy", "newer checkpoint", "unchanged"])("protects a quota-limited sign-out replacement (%s)", phase => {
        const { key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `replacement-full-${phase}`, signedOut: true });
        const old = read();
        const next = read();
        next.domainStates.liveChatContext = { requestId: "next" };
        const newer = read();
        newer.domainStates.liveChatContext = { requestId: "newer" };
        const reset = { eventName: key, payload: { domainStates: {}, appStates: { conversationState: ConversationState.Loading } } };
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const store = defaultClientDataStoreProvider(30);
        const write = Storage.prototype.setItem;
        let replacing = false;
        let interrupted = false;
        const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (this.getItem(name) === null) {
                if (replacing && name.startsWith(`${key}:generation:`)) {
                    interrupted = true;
                    if (phase === "removed") {
                        store.removeData(key);
                    } else if (phase === "newer legacy") {
                        write.call(this, key, JSON.stringify({ data: JSON.stringify(newer), expiry: Date.now() + 60000 }));
                    }
                }
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            if (replacing && phase === "newer checkpoint") {
                spy.mockRestore();
                save({ eventName: key, payload: newer }, old);
            }
            write.call(this, name, value);
        });
        const delayed = save(reset, old);
        replacing = true;
        const event = save({ eventName: key, payload: next }, phase === "unchanged" ? undefined : old);
        expect(interrupted).toBe(true);
        if (phase === "unchanged") {
            expect(read().domainStates.liveChatContext).toEqual(next.domainStates.liveChatContext);
        }
        spy.mockRestore();
        BroadcastService.getAnyMessage().next(event);
        BroadcastService.getAnyMessage().next(delayed);
        if (phase === "removed") {
            expect(store.getData(key)).toBeFalsy();
        } else {
            const expected = phase === "unchanged" ? next : newer;
            expect(read().domainStates.liveChatContext).toEqual(expected.domainStates.liveChatContext);
            BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
            expect(read().domainStates.liveChatContext).toEqual(expected.domainStates.liveChatContext);
        }
    });

    it("reloads only the sign-out replacement during adapter setup when quota blocks new keys", async () => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: "full-reload", signedOut: true });
        const old = read();
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        sdk.startChat.mockResolvedValueOnce(undefined);
        const write = Storage.prototype.setItem;
        const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (this.getItem(name) === null) {
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            write.call(this, name, value);
        });
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        first.unmount();
        expect(read().appStates.isUserAuthenticated).toBe(false);
        expect(read().domainStates.liveChatContext).toEqual(replacement);
        spy.mockRestore();
        BroadcastService.getAnyMessage().next({ eventName: key, payload: old });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: replacement }));
    });

    it.each(["reset", "replacement"])("reloads before the sign-out %s broadcast reaches storage", async phase => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Active, liveChatContext, { signedOut: true });
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        if (phase === "replacement") {
            sdk.startChat.mockResolvedValueOnce(undefined);
        }
        post.mockImplementation(message => {
            if (message.eventName !== key) {
                BroadcastService.getAnyMessage().next(message);
            }
        });
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(phase === "reset" ? sdk.startChat : sdk.createChatAdapter).toHaveBeenCalled());
        const messages = post.mock.calls.map(([message]) => message).filter(message => message.eventName === key);
        expect(messages.length).toBeGreaterThan(1);
        // A queued snapshot of the signed-in chat can arrive just before unload.
        act(() => BroadcastService.getAnyMessage().next(messages[0]));
        first.unmount();
        expect(read().appStates.isUserAuthenticated).toBe(false);
        expect(read().domainStates.liveChatContext).toEqual(phase === "reset" ? undefined : replacement);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        if (phase === "reset") {
            expect(sdk.getConversationDetails).toHaveBeenCalledTimes(1);
            expect(sdk.startChat).toHaveBeenCalledTimes(1);
        } else {
            expect(sdk.getConversationDetails).toHaveBeenNthCalledWith(2, { liveChatContext: replacement });
            expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: replacement }));
        }
    });

    it.each([undefined, "previous"])("retries only the replacement chat after sign-out during restore (%#)", async popoutReconnectId => {
        const { sdk, props, read } = setup(false, ConversationState.Active, liveChatContext, { popoutReconnectId, signedOut: true });
        const replacement = { requestId: "new", chatToken: { chatId: "new-chat" } };
        let finishStart!: () => void;
        sdk.startChat.mockReturnValueOnce(new Promise<void>(resolve => { finishStart = resolve; }));
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getCurrentLiveChatContext.mockResolvedValue(replacement);
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ wasAuthenticated: true })));
        expect(sdk.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "previous" }));
        expect(sdk.startChat).not.toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(read().appStates.reconnectId).toBeUndefined();
        expect(read().appStates.unreadMessageCount).toBe(0);
        await act(async () => { finishStart(); });
        await waitFor(() => expect(sdk.createChatAdapter).toHaveBeenCalled());
        first.unmount();
        expect(read().domainStates.liveChatContext).toEqual(replacement);
        expect(read().appStates.isUserAuthenticated).toBe(false);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: replacement }));
    });

    it.each([
        { error: ChatSDKErrorName.InvalidConversation, newer: true, legacyRoot: false },
        { error: ChatSDKErrorName.ClosedConversation, newer: true, legacyRoot: true },
        { error: ChatSDKErrorName.ClosedConversation, newer: false, legacyRoot: false }
    ])("discards only the failed restore after $error (newer: $newer)", async ({ error, newer, legacyRoot }) => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Active, liveChatContext);
        const saved = read();
        let fail!: () => void;
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockReturnValueOnce(new Promise<void>((_, reject) => { fail = () => reject(new ChatSDKError(error)); }));
        post.mockImplementation(() => undefined);
        const widget = render(<LiveChatWidget {...props} />, { legacyRoot });
        await waitFor(() => expect(sdk.startChat).toHaveBeenCalled());
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        if (newer) {
            registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: replacement });
        }
        await act(async () => { fail(); });
        expect(widget.getByText("Start")).toBeDefined();
        const expected = newer ? replacement.domainStates.liveChatContext : undefined;
        expect(read().domainStates.liveChatContext).toEqual(expected);
        act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: saved }));
        expect(read().domainStates.liveChatContext).toEqual(expected);
        expect(read().appStates.conversationState).toBe(newer ? ConversationState.Active : ConversationState.Closed);
        expect(read().appStates.unreadMessageCount).toBe(newer ? 3 : 0);
    });

    it.each(["lookup", "start", "adapter", "supplied", "context", "unchanged"] as const)("rechecks restore ownership and reloads the current chat after %s", async phase => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `late-success-${phase}` });
        const cache = new Map<string, string>();
        const contextDataStore = phase === "supplied" ? {
            getData: (id: string) => cache.get(id),
            setData: (id: string, value: string) => cache.set(id, value),
            removeData: (id: string) => cache.delete(id)
        } : undefined;
        const widgetProps = { ...props, contextDataStore };
        const current = () => getLiveChatWidgetContextInitialState(widgetProps);
        let resume!: () => void;
        const pending = new Promise<void>(resolve => { resume = resolve; });
        const lookup = phase === "lookup" ? pending : Promise.resolve();
        sdk.getConversationDetails.mockReturnValueOnce(lookup.then(() => ({ state: LiveWorkItemState.Active })));
        sdk.startChat.mockReturnValueOnce(phase === "start" ? pending : Promise.resolve());
        const adapter = { end: jest.fn() };
        sdk.createChatAdapter.mockReturnValueOnce(phase === "adapter" ? pending.then(() => adapter) : Promise.resolve(adapter));
        sdk.getChatToken.mockReturnValueOnce(phase === "supplied" ? pending.then(() => liveChatContext.chatToken) : Promise.resolve(liveChatContext.chatToken));
        sdk.getCurrentLiveChatContext.mockReturnValueOnce(pending.then(() => liveChatContext));
        const widget = render(<LiveChatWidget {...widgetProps} />, { legacyRoot: phase === "adapter" });
        if (contextDataStore) {
            contextDataStore.setData(key, JSON.stringify(read()));
            fireEvent.click(widget.getByText("Start"));
        }
        const waiting = {
            lookup: sdk.getConversationDetails, start: sdk.startChat, adapter: sdk.createChatAdapter, supplied: sdk.getChatToken,
            context: sdk.getCurrentLiveChatContext, unchanged: sdk.getCurrentLiveChatContext
        };
        await waitFor(() => expect(waiting[phase]).toHaveBeenCalled());
        if (phase === "context" || phase === "unchanged") {
            expect(sdk.createChatAdapter).toHaveBeenCalledTimes(1);
            expect(sdk.getChatToken).toHaveBeenCalledTimes(1);
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext }));
        }
        const replacement = current();
        const unchanged = phase === "unchanged";
        if (!unchanged) {
            replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
            replacement.domainStates.chatToken = replacement.domainStates.liveChatContext.chatToken;
            if (contextDataStore) {
                contextDataStore.setData(key, JSON.stringify(replacement));
            } else {
                registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: replacement });
            }
        }
        expect(current().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        const during = current();
        await act(async () => { resume(); });
        expect([during, current()].map(state => state.domainStates.liveChatContext)).toEqual([
            replacement.domainStates.liveChatContext, replacement.domainStates.liveChatContext
        ]);
        const localStates = post.mock.calls.map(([event]) => event).filter(event => event.eventName === key);
        expect(localStates[localStates.length - 1].payload.appStates.conversationState).toBe(unchanged ? ConversationState.Active : ConversationState.Closed);
        expect(sdk.startChat).toHaveBeenCalledTimes(phase === "lookup" ? 0 : 1);
        const disconnect = phase !== "lookup" && !unchanged;
        expect(sdk.endChat).toHaveBeenCalledTimes(disconnect ? 1 : 0);
        if (disconnect) {
            expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: true });
        }
        expect(adapter.end).toHaveBeenCalledTimes(disconnect && phase !== "start" ? 1 : 0);

        widget.unmount();
        if (phase === "context") {
            expect(sdk.endChat).toHaveBeenCalledTimes(1);
            expect(adapter.end).toHaveBeenCalledTimes(1);
        }
        sdk.startChat.mockReset().mockReturnValue(new Promise<void>(() => undefined));
        sdk.getConversationDetails.mockResolvedValueOnce({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...widgetProps} />); });
        expect(sdk.getConversationDetails).toHaveBeenLastCalledWith({ liveChatContext: replacement.domainStates.liveChatContext });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: replacement.domainStates.liveChatContext }));
    });

    it.each([
        { signedOut: true, phase: "context", replace: true },
        { signedOut: true, phase: "adapter", replace: true },
        { signedOut: true, phase: "adapter", replace: false },
        { signedOut: false, phase: "start", replace: true },
        { signedOut: false, phase: "adapter", replace: true },
        { signedOut: false, phase: "adapter", replace: false },
        { signedOut: false, phase: "token", replace: true },
        { signedOut: false, phase: "context", replace: true },
        { signedOut: false, phase: "context", replace: false }
    ] as const)("tracks the current chat through sign-out or reconnect (%j)", async ({ signedOut, phase, replace }) => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Active, signedOut ? liveChatContext : undefined, {
            widgetId: `ownership-${signedOut}-${phase}-${replace}`, signedOut,
            popoutReconnectId: signedOut ? undefined : "previous", autoReconnect: !signedOut
        });
        const original = read();
        const local = signedOut ? { requestId: "signed-out", chatToken: { chatId: "fresh" } } : liveChatContext;
        let resume!: () => void;
        const pending = new Promise<void>(resolve => { resume = resolve; });
        const adapter = { end: jest.fn() };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockResolvedValueOnce({ reconnectId: "refreshed" }).mockResolvedValue({});
        sdk.startChat.mockReturnValueOnce(phase === "start" ? pending : Promise.resolve());
        sdk.createChatAdapter.mockReturnValueOnce(phase === "adapter" ? pending.then(() => adapter) : Promise.resolve(adapter));
        sdk.getChatToken.mockReturnValueOnce(phase === "token" ? pending.then(() => local.chatToken) : Promise.resolve(local.chatToken));
        sdk.getCurrentLiveChatContext.mockReturnValueOnce(phase === "context" ? pending.then(() => local) : Promise.resolve(local));
        const widget = render(<LiveChatWidget {...props} />);
        const waiting = { start: sdk.startChat, adapter: sdk.createChatAdapter, token: sdk.getChatToken, context: sdk.getCurrentLiveChatContext };
        await waitFor(() => expect(waiting[phase]).toHaveBeenCalled());
        const update = read();
        if (signedOut) {
            expect(update.domainStates.liveChatContext).toEqual(phase === "context" ? undefined : local);
            expect(update.appStates.isUserAuthenticated).toBe(false);
        } else {
            expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ reconnectId: "refreshed" }));
            expect(update.appStates.reconnectId).toBe("refreshed");
            expect(update.domainStates.liveChatContext).toBeUndefined();
            if (phase === "context") {
                expect(update.domainStates.chatToken).toEqual(local.chatToken);
            }
        }
        const other = { requestId: "other", chatToken: { chatId: "other-chat" } };
        if (phase === "token") {
            update.appStates.reconnectId = "other-reconnect";
        } else if (replace) {
            update.appStates.conversationState = ConversationState.Active;
            update.appStates.reconnectId = undefined;
            update.domainStates.liveChatContext = other;
            update.domainStates.chatToken = other.chatToken;
        } else if (phase === "context") {
            // The same token still identifies this chat after another reconnect ID refresh.
            update.appStates.reconnectId = "rotated";
        }
        registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: update });
        expect(read().domainStates.liveChatContext).toEqual(update.domainStates.liveChatContext);
        expect(read().appStates.reconnectId).toBe(update.appStates.reconnectId);
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        expect(read().appStates.isMinimized).toBe(replace ? update.appStates.isMinimized : true);
        await act(async () => { resume(); });
        const states = post.mock.calls.map(([event]) => event).filter(event => event.eventName === key);
        expect(states[states.length - 1].payload.appStates.conversationState).toBe(replace ? ConversationState.Closed : ConversationState.Active);
        if (replace) {
            expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: !signedOut });
        } else {
            expect(read().appStates.isMinimized).toBe(true);
        }
        widget.unmount();
        expect(sdk.endChat).toHaveBeenCalledTimes(replace ? 1 : 0);
        const adapterCreated = phase !== "start" && !(signedOut && phase === "context");
        expect(adapter.end).toHaveBeenCalledTimes(replace && adapterCreated ? 1 : 0);

        if (replace) {
            act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: original }));
            expect(read().appStates.reconnectId).toBe(update.appStates.reconnectId);
        }
        const expected = phase === "token" ? undefined : replace ? other : local;
        expect(read().domainStates.liveChatContext).toEqual(expected);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenLastCalledWith(expected ? { liveChatContext: expected } : {});
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining(
            phase === "token" ? { reconnectId: "other-reconnect" } : replace || signedOut ? { liveChatContext: expected } : { reconnectId: "refreshed" }
        ));
    });

    it.each([
        { supplied: true, phase: "start", reset: "remove" },
        { supplied: true, phase: "start", reset: "close" },
        { supplied: true, phase: "adapter", reset: "remove" },
        { supplied: true, phase: "adapter", reset: "close" },
        { supplied: false, phase: "start", reset: "remove" },
        { supplied: false, phase: "adapter", reset: "remove" },
        { supplied: false, phase: "start", reset: "close" },
        { supplied: false, phase: "adapter", reset: "close" },
        { supplied: false, phase: "context", reset: "remove" },
        { supplied: false, phase: "adapter", reset: "remove", signedOut: true },
        { supplied: true, phase: "start", reset: "close", signedOut: true },
        { supplied: false, phase: "adapter", reset: "remove", failedEditRead: true },
        { supplied: false, phase: "start", reset: "close", reject: true },
        { supplied: true, phase: "adapter", reset: "remove", reject: true },
        { supplied: false, phase: "token", reset: "remove", reject: true },
        { supplied: true, phase: "context", reset: "close", reject: true },
        { supplied: true, phase: "adapter", reset: "unavailable" },
        { supplied: false, phase: "adapter", reset: "expired" }
    ] as const)("checks a pending restore after a cache reset (%j)", async scenario => {
        const { supplied, phase, reset } = scenario;
        const signedOut = "signedOut" in scenario && scenario.signedOut;
        const rejected = "reject" in scenario;
        const { sdk, props, key, read, post } = setup(false, ConversationState.Active, liveChatContext, {
            widgetId: `reset-${supplied}-${phase}-${reset}-${signedOut}-${rejected}-${"failedEditRead" in scenario}`, signedOut
        });
        const cache = new Map([[key, JSON.stringify(read())]]);
        const custom = {
            getData: jest.fn((id: string) => cache.get(id)),
            setData: (id: string, value: string) => cache.set(id, value),
            removeData: (id: string) => cache.delete(id)
        };
        const widgetProps = { ...props, contextDataStore: supplied ? custom : undefined };
        const current = () => getLiveChatWidgetContextInitialState(widgetProps);
        const store = supplied ? custom : defaultClientDataStoreProvider(30);
        let resume!: () => void;
        const pending = new Promise<void>((resolve, reject) => {
            resume = rejected ? () => reject(new Error("Setup failed")) : resolve;
        });
        const adapter = { end: jest.fn() };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockReturnValueOnce(phase === "start" ? pending : Promise.resolve());
        sdk.createChatAdapter.mockReturnValueOnce(phase === "adapter" ? pending.then(() => adapter) : Promise.resolve(adapter));
        const local = signedOut ? { requestId: "replacement", chatToken: { chatId: "fresh" } } : liveChatContext;
        sdk.getChatToken.mockReturnValueOnce(phase === "token" ? pending.then(() => local.chatToken) : Promise.resolve(local.chatToken));
        sdk.getCurrentLiveChatContext.mockReturnValueOnce(phase === "context" ? pending.then(() => local) : Promise.resolve(local));
        const widget = render(<LiveChatWidget {...widgetProps} />);
        const waiting = { start: sdk.startChat, adapter: sdk.createChatAdapter, token: sdk.getChatToken, context: sdk.getCurrentLiveChatContext };
        await waitFor(() => expect(waiting[phase]).toHaveBeenCalled());
        expect(current().domainStates.liveChatContext).toEqual(signedOut && phase === "start" ? undefined : local);
        post.mockClear();
        if (reset === "remove") {
            store.removeData(key);
        } else if (reset === "close") {
            const closed = current();
            closed.appStates.conversationState = ConversationState.Closed;
            closed.domainStates.liveChatContext = undefined;
            closed.domainStates.chatToken = undefined;
            if (supplied) {
                custom.setData(key, JSON.stringify(closed));
            } else {
                registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: closed });
            }
        } else if (reset === "expired") {
            jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60000);
        } else {
            custom.getData.mockImplementationOnce(() => { throw new Error("Temporary read failure"); });
        }
        const retained = reset === "unavailable";
        if (!retained) {
            expect(current().domainStates.liveChatContext).toBeUndefined();
            if (phase === "adapter") {
                if ("failedEditRead" in scenario) {
                    jest.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => { throw new Error("Temporary read failure"); });
                }
                act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
                expect(current().domainStates.liveChatContext).toBeUndefined();
            }
        }
        await act(async () => { resume(); });
        const states = post.mock.calls.map(([event]) => event).filter(event => event.eventName === key);
        if (!retained) {
            expect(states.some(event => event.payload.appStates.conversationState === ConversationState.Active)).toBe(false);
        }
        expect(states[states.length - 1].payload.appStates.conversationState).toBe(retained ? ConversationState.Active : ConversationState.Closed);
        const disconnect = !retained && !(rejected && phase === "start");
        const dispose = disconnect && phase !== "start" && !(rejected && phase === "adapter");
        expect(sdk.endChat).toHaveBeenCalledTimes(disconnect ? 1 : 0);
        expect(adapter.end).toHaveBeenCalledTimes(dispose ? 1 : 0);
        if (disconnect) {
            expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: !signedOut });
        }
        widget.unmount();
        expect(sdk.endChat).toHaveBeenCalledTimes(disconnect ? 1 : 0);
        expect(adapter.end).toHaveBeenCalledTimes(dispose ? 1 : 0);
        expect(current().domainStates.liveChatContext).toEqual(retained ? liveChatContext : undefined);
        sdk.startChat.mockClear();
        sdk.getConversationDetails.mockClear();
        await act(async () => { render(<LiveChatWidget {...widgetProps} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(retained ? 1 : 0);
        expect(sdk.startChat).toHaveBeenCalledTimes(retained ? 1 : 0);
    });

    it.each(["remove", "supplied remove", "close", "expire", "expire with cleanup", "expire then remove", "replace generation"])(
        "guards a pending edit between ownership and reservation (%s)", async phase => {
            const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `edit-race-${phase}` });
            const store = defaultClientDataStoreProvider(30);
            const widgetProps = { ...props, controlProps: { ...props.controlProps, cacheTtlInMins: 30 },
                contextDataStore: phase === "supplied remove" ? store : undefined };
            let finish!: () => void;
            sdk.getConversationDetails.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })
                .then(() => ({ state: LiveWorkItemState.Active }))).mockReturnValue(new Promise(() => undefined));
            const widget = render(<LiveChatWidget {...widgetProps} />);
            await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalled());
            const now = Date.now();
            const clock = jest.spyOn(Date, "now").mockReturnValue(now + 29 * 60000);
            const original = read();
            original.appStates.isMinimized = false;
            let paused = false;
            if (widgetProps.contextDataStore) {
                const get = store.getData;
                jest.spyOn(store, "getData").mockImplementationOnce(id => {
                    const result = get(id);
                    store.removeData(key);
                    paused = true;
                    return result;
                });
            } else {
                const write = Storage.prototype.setItem;
                jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
                    if (!paused && name.startsWith(`${key}:writer:`)) {
                        paused = true;
                        if (phase.startsWith("expire")) {
                            clock.mockReturnValue(now + 31 * 60000);
                            if (phase !== "expire") {
                                store.getData(key);
                            }
                            if (phase.endsWith("remove")) {
                                store.removeData(key);
                            }
                        } else if (phase === "close") {
                            original.appStates.conversationState = ConversationState.Closed;
                            original.domainStates.liveChatContext = undefined;
                            registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: original });
                        } else {
                            store.removeData(key);
                            if (phase === "replace generation") {
                                registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: original });
                            }
                        }
                    }
                    write.call(this, name, value);
                });
            }
            act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
            expect(paused).toBe(true);
            await act(async () => { finish(); });
            expect(sdk.startChat).toHaveBeenCalledTimes(phase === "expire" || phase === "expire with cleanup" ? 1 : 0);
            widget.unmount();
            sdk.getConversationDetails.mockClear();
            await act(async () => { render(<LiveChatWidget {...widgetProps} />); });
            if (phase.endsWith("remove") || phase === "close") {
                expect(sdk.getConversationDetails).not.toHaveBeenCalled();
            } else {
                expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext });
                expect(read().appStates.isMinimized).toBe(phase.startsWith("expire"));
            }
        });

    it.each(["same", "different", "different with request"])("checks a known chat ID before a shared reconnect ID (%s)", async phase => {
        const { sdk, key, read, props, post } = setup(false, ConversationState.Active, undefined, {
            widgetId: `shared-reconnect-${phase}`, popoutReconnectId: "R"
        });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const replacement = read();
        const conflict = phase !== "same";
        const token = conflict ? { chatId: "other" } : liveChatContext.chatToken;
        replacement.domainStates.chatToken = token;
        if (phase === "different with request") {
            replacement.domainStates.liveChatContext = { requestId: "new", chatToken: token };
        }
        const adapter = { end: jest.fn() };
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockResolvedValueOnce(undefined);
        sdk.createChatAdapter.mockResolvedValueOnce(adapter);
        sdk.getChatToken.mockImplementationOnce(async () => {
            save({ eventName: key, payload: replacement });
            post.mockClear();
            return liveChatContext.chatToken;
        });
        sdk.getCurrentLiveChatContext.mockResolvedValue(liveChatContext);
        const widget = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getChatToken).toHaveBeenCalled());
        const states = post.mock.calls.map(([event]) => event).filter(event => event.eventName === key);
        expect(states.some(event => event.payload.appStates.conversationState === ConversationState.Active)).toBe(!conflict);
        widget.unmount();
        expect(adapter.end).toHaveBeenCalledTimes(conflict ? 1 : 0);
        expect(sdk.endChat).toHaveBeenCalledTimes(conflict ? 1 : 0);
        if (conflict) {
            expect(sdk.endChat).toHaveBeenCalledWith({ isSessionEnded: true });
        }
        expect(read().domainStates.chatToken).toEqual(token);
        const expected = conflict ? replacement.domainStates.liveChatContext : liveChatContext;
        expect(read().domainStates.liveChatContext).toEqual(expected);
        sdk.getConversationDetails.mockClear();
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledWith(expected ? { liveChatContext: expected } : {});
        expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ reconnectId: "R" }));
        expect(read().domainStates.chatToken).toEqual(token);
    });

    it.each(["token", "context"])("accepts a rotated reconnect ID when the %s confirms the chat", async phase => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, undefined, {
            widgetId: `rotated-before-${phase}`, popoutReconnectId: "previous", autoReconnect: true
        });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.getChatReconnectContext.mockResolvedValueOnce({ reconnectId: "refreshed" });
        sdk.startChat.mockResolvedValueOnce(undefined);
        const adapter = { end: jest.fn() };
        sdk.createChatAdapter.mockImplementationOnce(async () => {
            const update = read();
            update.appStates.reconnectId = "rotated";
            save({ eventName: key, payload: update });
            return adapter;
        });
        sdk.getChatToken.mockImplementationOnce(async () => {
            if (phase === "token") {
                const update = read();
                update.domainStates.chatToken = liveChatContext.chatToken;
                save({ eventName: key, payload: update });
            }
            return liveChatContext.chatToken;
        });
        sdk.getCurrentLiveChatContext.mockResolvedValue(phase === "context" ? { ...liveChatContext, reconnectId: "rotated" } : liveChatContext);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getCurrentLiveChatContext).toHaveBeenCalled();
        expect(sdk.endChat).not.toHaveBeenCalled();
        expect(adapter.end).not.toHaveBeenCalled();
        expect(read().appStates.reconnectId).toBe("rotated");
    });

    it.each(["same", "token", "closed"] as const)("preserves the live chat after a busy final read and later edits (%s)", async identity => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `busy-final-${identity}` });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockResolvedValueOnce(undefined);
        const adapter = { end: jest.fn() };
        sdk.createChatAdapter.mockResolvedValueOnce(adapter);
        sdk.getChatToken.mockResolvedValue(liveChatContext.chatToken);
        let finish!: () => void;
        sdk.getCurrentLiveChatContext.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(liveChatContext); }));
        const widget = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getCurrentLiveChatContext).toHaveBeenCalled());
        const latest = read();
        latest.domainStates.chatToken = undefined;
        const { spy, count } = rotateCheckpoints(key, latest, 3, identity === "token" ? "token" : "same");
        await act(async () => { finish(); });
        spy.mockRestore();
        expect(count()).toBe(3);
        expect(adapter.end).toHaveBeenCalledTimes(1);
        expect(sdk.endChat).toHaveBeenCalledTimes(1);
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        expect(read().domainStates.liveChatContext).toEqual(latest.domainStates.liveChatContext);
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: { topic: "pending" } }));
        expect(read().domainStates.liveChatContext).toEqual(latest.domainStates.liveChatContext);
        let expected = latest.domainStates.liveChatContext;
        if (identity === "closed") {
            const closed = read();
            closed.appStates.conversationState = ConversationState.Closed;
            closed.domainStates.liveChatContext = undefined;
            registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: closed }, latest);
            expected = { requestId: "fresh", chatToken: { chatId: "fresh-chat" } };
            sdk.getChatToken.mockResolvedValue(expected.chatToken);
            sdk.getCurrentLiveChatContext.mockResolvedValue(expected);
        }
        if (identity !== "token") {
            sdk.startChat.mockResolvedValueOnce(undefined);
            sdk.createChatAdapter.mockResolvedValueOnce({});
            await act(async () => { fireEvent.click(widget.getByText("Start")); });
            expect(sdk.startChat).toHaveBeenCalledTimes(2);
            if (identity === "closed") {
                expect(sdk.startChat).not.toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext: expect.anything() }));
                act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: latest }));
            } else {
                expect(sdk.startChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ liveChatContext }));
            }
            act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SetCustomContext, payload: { topic: "owned" } }));
            expect(read().domainStates.customContext).toEqual({ topic: "owned" });
            expect(read().domainStates.liveChatContext).toEqual(expected);
        }
        widget.unmount();
        expect(adapter.end).toHaveBeenCalledTimes(1);
        expect(sdk.endChat).toHaveBeenCalledTimes(1);
        sdk.startChat.mockClear();
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining({ liveChatContext: expected }));
    });

    it.each([false, true])("orders reconnect rotation against a replacement at the base write (replacement: %s)", async replace => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, undefined, {
            widgetId: `rotation-race-${replace}`, popoutReconnectId: "R1"
        });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const prior = read();
        save({ eventName: key, payload: prior });
        const rotated = read();
        rotated.appStates.reconnectId = "R2";
        const other = read();
        other.appStates.reconnectId = undefined;
        other.domainStates.liveChatContext = liveChatContext;
        const write = Storage.prototype.setItem;
        let paused = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!paused && name === key) {
                paused = true;
                if (replace) {
                    save({ eventName: key, payload: other });
                }
            }
            write.call(this, name, value);
        });
        save({ eventName: key, payload: rotated, previousChatId: chatKeys(prior)[0] });
        expect(paused).toBe(true);
        expect(read().domainStates.liveChatContext).toEqual(replace ? liveChatContext : undefined);
        expect(read().appStates.reconnectId).toBe(replace ? undefined : "R2");
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining(replace ? { liveChatContext } : { reconnectId: "R2" }));
    });

    it.each([false, true])("keeps the correct chat when a reconnect gains a token (replacement: %s)", async replace => {
        const { sdk, key, read, props } = setup(false, ConversationState.Active, undefined, {
            widgetId: `token-identity-${replace}`, popoutReconnectId: "reconnect"
        });
        const save = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        save({ eventName: key, payload: read() });
        const update = read();
        update.domainStates.chatToken = liveChatContext.chatToken;
        const other = read();
        other.appStates.reconnectId = undefined;
        other.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "other" } };
        const write = Storage.prototype.setItem;
        const spy = pauseCacheWrite(key, function (name, value) {
            if (replace) {
                save({ eventName: key, payload: other });
            }
            write.call(this, name, value);
        });
        save({ eventName: key, payload: update });
        expect(spy).toHaveBeenCalledWith(key, expect.any(String));
        spy.mockRestore();
        const expected = replace ? other : update;
        expect(read().domainStates.liveChatContext).toEqual(expected.domainStates.liveChatContext);
        expect(read().domainStates.chatToken).toEqual(expected.domainStates.chatToken);
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.startChat).toHaveBeenCalledWith(expect.objectContaining(
            replace ? { liveChatContext: other.domainStates.liveChatContext } : { reconnectId: "reconnect" }
        ));
    });

    it.each(["base", "base with cleanup", "checkpoint"])("keeps a new chat saved during the %s write of a restore update", async phase => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext, { widgetId: `paused-${phase}` });
        sdk.getConversationDetails.mockReturnValue(new Promise(() => undefined));
        render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalled());
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        const other = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        const write = Storage.prototype.setItem;
        let interrupted = false;
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
            if (!interrupted && (phase === "checkpoint" ? name.startsWith(`${key}:checkpoint:`) : name === key)) {
                interrupted = true;
                other({ eventName: key, payload: replacement });
                if (phase === "base with cleanup") {
                    const prior = read();
                    prior.domainStates.liveChatContext = { requestId: "prior" };
                    other({ eventName: key, payload: { domainStates: {}, appStates: {} } }, prior);
                }
            }
            write.call(this, name, value);
        });
        act(() => BroadcastService.postMessage({ eventName: BroadcastEvent.SyncMinimize, payload: { minimized: true } }));
        expect(interrupted).toBe(true);
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        const closed = read();
        closed.domainStates.liveChatContext = undefined;
        closed.appStates.conversationState = ConversationState.Closed;
        other({ eventName: key, payload: closed }, replacement);
        expect(read().domainStates.liveChatContext).toBeUndefined();
    });

    it.each([
        { phase: "start", hideErrorUIPane: false, newer: true },
        { phase: "adapter", hideErrorUIPane: true, newer: true },
        { phase: "adapter", hideErrorUIPane: false, newer: true },
        { phase: "start", hideErrorUIPane: true, newer: true },
        { phase: "start", hideErrorUIPane: true, newer: false },
        { phase: "adapter", hideErrorUIPane: false, newer: false }
    ])("publishes a failure locally without replacing a newer chat (%j)", async ({ phase, hideErrorUIPane, newer }) => {
        const { sdk, props, key, read, post } = setup(false, ConversationState.Active, liveChatContext, {
            widgetId: `failure-${phase}-${hideErrorUIPane}-${newer}`
        });
        let fail!: () => void;
        const pending = new Promise<void>((_, reject) => { fail = () => reject(new Error("Restore failed")); });
        sdk.getConversationDetails.mockResolvedValue({ state: LiveWorkItemState.Active });
        sdk.startChat.mockReturnValueOnce(phase === "start" ? pending : Promise.resolve());
        sdk.createChatAdapter.mockReturnValueOnce(pending);
        render(<LiveChatWidget {...props} controlProps={{ ...props.controlProps, hideErrorUIPane }} />, { legacyRoot: phase === "adapter" });
        await waitFor(() => expect(phase === "start" ? sdk.startChat : sdk.createChatAdapter).toHaveBeenCalled());
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        if (newer) {
            registerBroadcastServiceForStorage(key, 30, StorageType.localStorage)({ eventName: key, payload: replacement });
        }
        await act(async () => { fail(); });
        const failure = { conversationState: hideErrorUIPane ? ConversationState.Loading : ConversationState.Error, startChatFailed: true };
        expect(post).toHaveBeenCalledWith(expect.objectContaining({ eventName: key, payload: expect.objectContaining({
            appStates: expect.objectContaining(failure)
        }) }));
        expect(read().domainStates.liveChatContext).toEqual(newer ? replacement.domainStates.liveChatContext : liveChatContext);
        expect(read().appStates).toMatchObject(newer ? { conversationState: ConversationState.Active, startChatFailed: false } : failure);
    });

    it.each([undefined, liveChatContext])("does not promote an unrelated Loading snapshot to a restore (%#)", async context => {
        const { sdk, props, read } = setup(false, ConversationState.Loading, context);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).not.toHaveBeenCalled();
        expect(sdk.startChat).not.toHaveBeenCalled();
        expect(read().appStates.conversationState).toBe(ConversationState.Closed);
    });

    it.each([
        { state: LiveWorkItemState.Closed, legacyRoot: false },
        { state: LiveWorkItemState.WrapUp, legacyRoot: true }
    ])("keeps another tab's newer chat when a late lookup returns $state", async ({ state, legacyRoot }) => {
        const { sdk, props, key, post, read } = setup(false, ConversationState.Active, liveChatContext);
        const saved = read();
        saved.domainStates.chatToken = liveChatContext.chatToken;
        defaultClientDataStoreProvider(30).setData(key, JSON.stringify(saved));
        let finishLookup!: () => void;
        sdk.getConversationDetails.mockReturnValue(new Promise(resolve => { finishLookup = () => resolve({ state }); }));
        post.mockImplementation(() => undefined);
        render(<LiveChatWidget {...props} />, { legacyRoot });
        await waitFor(() => expect(sdk.getConversationDetails).toHaveBeenCalledWith({ liveChatContext }));
        const replacement = read();
        replacement.domainStates.liveChatContext = { requestId: "new", chatToken: { chatId: "new-chat" } };
        replacement.domainStates.chatToken = replacement.domainStates.liveChatContext.chatToken;
        const otherTab = registerBroadcastServiceForStorage(key, 30, StorageType.localStorage);
        otherTab({ eventName: key, payload: replacement });
        post.mockClear();

        await act(async () => { finishLookup(); });
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        const cleanup = post.mock.calls.map(([message]) => message).filter(message => message.eventName === key);
        expect(cleanup.length).toBeGreaterThan(0);
        act(() => cleanup.forEach(message => BroadcastService.getAnyMessage().next(message)));
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: saved }));
        expect(read().domainStates.liveChatContext).toEqual(replacement.domainStates.liveChatContext);
        expect(read().appStates.conversationState).toBe(ConversationState.Active);
        expect(sdk.startChat).not.toHaveBeenCalled();
    });

    it.each([{}, { state: undefined, canRenderPostChat: "false" }])("accepts another tab's active chat after an inconclusive lookup (%j)", async details => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext);
        const active = read();
        sdk.getConversationDetails.mockResolvedValue(details);
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(read().domainStates.liveChatContext).toBeUndefined();
        act(() => BroadcastService.getAnyMessage().next({ eventName: key, payload: active }));
        expect(read().domainStates.liveChatContext).toEqual(liveChatContext);
    });

    it.each([LiveWorkItemState.Closed, LiveWorkItemState.WrapUp])("clears %s context and unread count before broadcast delivery", async state => {
        const { sdk, props, post, read } = setup(false, ConversationState.Active, liveChatContext);
        post.mockImplementation(() => undefined);
        sdk.getConversationDetails.mockResolvedValue({ state });
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(read().domainStates.liveChatContext).toBeUndefined();
        expect(read().appStates.unreadMessageCount).toBe(0);
    });

    it.each([LiveWorkItemState.Closed, LiveWorkItemState.WrapUp])("clears a %s chat instead of retrying it", async state => {
        const { sdk, props, key, read } = setup(false, ConversationState.Active, liveChatContext);
        const saved = read();
        saved.appStates.reconnectId = "previous";
        saved.domainStates.chatToken = liveChatContext.chatToken;
        defaultClientDataStoreProvider(30).setData(key, JSON.stringify(saved));
        sdk.getConversationDetails.mockResolvedValueOnce({ state }).mockResolvedValue({ state: LiveWorkItemState.Active });
        const first = render(<LiveChatWidget {...props} />);
        await waitFor(() => expect(read().appStates.conversationState).toBe(ConversationState.Closed));
        first.unmount();
        const cleared = read();
        await act(async () => { render(<LiveChatWidget {...props} />); });
        expect(sdk.getConversationDetails).toHaveBeenCalledTimes(1);
        expect(sdk.startChat).not.toHaveBeenCalled();
        expect(cleared.domainStates.liveChatContext).toBeUndefined();
        expect(cleared.domainStates.chatToken).toBeUndefined();
        expect(cleared.appStates.reconnectId).toBeUndefined();
        expect(cleared.appStates.unreadMessageCount).toBe(0);
    });
});
