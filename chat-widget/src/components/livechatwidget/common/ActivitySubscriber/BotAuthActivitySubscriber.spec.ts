/* eslint-disable @typescript-eslint/no-explicit-any */
import { BroadcastEvent, TelemetryEvent } from "../../../../common/telemetry/TelemetryConstants";
import { BotAuthActivitySubscriber, EXTENDED_BOT_AUTH_WAIT_MS } from "./BotAuthActivitySubscriber";
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { TelemetryHelper } from "../../../../common/telemetry/TelemetryHelper";

jest.mock("@microsoft/omnichannel-chat-components", () => ({
    BroadcastService: {
        getMessageByEventName: jest.fn(),
        postMessage: jest.fn()
    }
}));
jest.mock("../../../../common/telemetry/TelemetryHelper", () => ({
    TelemetryHelper: { logLoadingEvent: jest.fn() }
}));
jest.mock("../../../../common/telemetry/TelemetryManager", () => ({
    TelemetryManager: { InternalTelemetryData: { conversationId: "conversation-1" } }
}));

interface IFakeSubscription {
    callback: (data: any) => void;
    active: boolean;
}

// How the LCW host answers.
// "scoped": echoes the card's requestId, reports a registered provider and pushes the provider's result when it arrives.
// "legacy": an older host that answers each request with an untagged snapshot of the stored result and never pushes.
// "none": no responder (a standalone consumer).
type HostMode = "scoped" | "legacy" | "none";

interface IFakeHost {
    mode: HostMode;
    providerRegistered: boolean;
    // The provider's result as stored by the host. Separate from what any reply carries.
    result?: boolean;
    cardRequestId?: string;
    subscribersWhenCardPosted?: number;
}

const signInActivity = () => ({
    attachments: [{
        contentType: "application/vnd.microsoft.card.oauth",
        content: {
            buttons: [{ value: "https://token.botframework.com/api/oauth/signin?signin=abc123" }],
            tokenPostResource: { sasUrl: "https://example.com/sas" }
        }
    }]
});

const flushPromises = async () => {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
};

// Small steps so a reply is processed at the time it arrives, not at the next interval boundary.
const advance = async (ms: number, step = 100) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
        jest.advanceTimersByTime(Math.min(step, ms - elapsed));
        await flushPromises();
    }
};

describe("BotAuthActivitySubscriber", () => {
    let subscriptions: IFakeSubscription[];
    let host: IFakeHost;

    const deliver = (payload: any) => subscriptions
        .filter(s => s.active)
        .forEach(s => s.callback({ eventName: BroadcastEvent.BotAuthConfigResponse, payload }));
    // Host replies arrive asynchronously, like BroadcastChannel messages.
    const reply = (payload: any) => {
        Promise.resolve().then(() => deliver(payload));
    };

    const onPost = (event: any) => {
        if (event.eventName === BroadcastEvent.SigninCardReceived) {
            host.cardRequestId = event.payload?.requestId;
            host.subscribersWhenCardPosted = subscriptions.filter(s => s.active).length;
        } else if (event.eventName === BroadcastEvent.BotAuthConfigRequest) {
            if (host.mode === "scoped") {
                reply({ requestId: event.payload?.requestId, response: host.result, functionIsSet: host.providerRegistered || undefined });
            } else if (host.mode === "legacy") {
                reply({ response: host.result });
            }
        }
    };

    // The provider's callback result reaches the host at atMs. Only a scoped host pushes it to the widget.
    const completeProviderAt = (atMs: number, show: boolean) => setTimeout(() => {
        host.result = show;
        if (host.mode === "scoped") {
            reply({ requestId: host.cardRequestId, response: show, functionIsSet: true });
        }
    }, atMs);

    const postedEvents = (eventName: string) => (BroadcastService.postMessage as jest.Mock).mock.calls
        .map(([event]) => event)
        .filter(event => event.eventName === eventName);

    const expectWaitEnded = (description: string) => expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        Event: TelemetryEvent.SetBotAuthProviderFetchConfig,
        Description: expect.stringContaining(description)
    }));

    const expectCleanedUp = () => {
        expect(subscriptions).toHaveLength(1);
        expect(subscriptions[0].active).toBe(false);
    };

    const startApply = async (fallbackShowSignInCard?: boolean, options: { fetchBotAuthConfigRetries?: number; fetchBotAuthConfigRetryInterval?: number } = {}) => {
        const subscriber = new BotAuthActivitySubscriber({ fallbackShowSignInCard, ...options });
        subscriber.observer = { next: jest.fn() };
        const activity = signInActivity();
        let settled = false;
        const result = subscriber.apply(activity).then(value => {
            settled = true;
            return value;
        });
        await flushPromises();
        return { activity, result, isSettled: () => settled };
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        subscriptions = [];
        host = { mode: "scoped", providerRegistered: true };
        (BroadcastService.getMessageByEventName as jest.Mock).mockImplementation(() => ({
            subscribe: (callback: (data: any) => void) => {
                const subscription: IFakeSubscription = { callback, active: true };
                subscriptions.push(subscription);
                return { unsubscribe: () => { subscription.active = false; } };
            }
        }));
        (BroadcastService.postMessage as jest.Mock).mockImplementation(onPost);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("subscribes before posting the card and tags the card and every request with one requestId", async () => {
        const { result } = await startApply();
        await advance(EXTENDED_BOT_AUTH_WAIT_MS);
        await result;

        const [cardEvent] = postedEvents(BroadcastEvent.SigninCardReceived);
        expect(host.subscribersWhenCardPosted).toBe(1);
        expect(cardEvent.payload).toEqual({ sasUrl: "https://example.com/sas", conversationId: "conversation-1", requestId: expect.any(String) });
        expect(postedEvents(BroadcastEvent.BotAuthConfigRequest).every(event => event.payload.requestId === cardEvent.payload.requestId)).toBe(true);
    });

    describe("with a scoped host and a registered provider", () => {
        it.each([100, 800, 4200, 5500])("hides the card as soon as the provider returns {show: false} at %i ms", async (atMs) => {
            const { result, isSettled } = await startApply();
            completeProviderAt(atMs, false);

            await advance(atMs);

            expect(isSettled()).toBe(true);
            expect(await result).toBeUndefined();
            expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.SetBotAuthProviderHideCard }));
            expect(postedEvents(BroadcastEvent.BotAuthConfigRequest)).toHaveLength(Math.floor(atMs / 1000) + 1);
            expectWaitEnded(`outcome: response, response: false, attempts: ${Math.floor(atMs / 1000) + 1}, waitMs: ${atMs}, providerRegistered: true, extendedWait: true, scopedReply: true`);
            expectCleanedUp();
            expect(jest.getTimerCount()).toBe(0);
        });

        it("shows the card when the provider returns {show: true} at 5500 ms, even with fallbackShowSignInCard false", async () => {
            const { activity, result, isSettled } = await startApply(false);
            completeProviderAt(5500, true);

            await advance(5500);

            expect(isSettled()).toBe(true);
            expect(await result).toBe(activity);
            expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.SetBotAuthProviderDisplayCard }));
            expectCleanedUp();
        });

        it("falls back after the 6 s wait when the provider has no result, and ignores a later result", async () => {
            const { activity, result } = await startApply();
            completeProviderAt(7000, false);

            await advance(EXTENDED_BOT_AUTH_WAIT_MS);

            expect(await result).toBe(activity);
            expect(postedEvents(BroadcastEvent.BotAuthConfigRequest)).toHaveLength(6);
            expectWaitEnded("outcome: noResponse, response: undefined, attempts: 6, waitMs: 6000, providerRegistered: true, extendedWait: true, scopedReply: true");
            expectCleanedUp();

            await advance(1000);
            expect(TelemetryHelper.logLoadingEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.SetBotAuthProviderHideCard }));
        });

        it.each([
            [{ fetchBotAuthConfigRetries: 3 }],
            [{ fetchBotAuthConfigRetryInterval: 1000 }],
            [{ fetchBotAuthConfigRetries: 3, fetchBotAuthConfigRetryInterval: 1000 }]
        ])("doesn't extend a wait the customer configured: %j", async (options) => {
            const { activity, result } = await startApply(undefined, options);

            await advance(3000);

            expect(await result).toBe(activity);
            expect(postedEvents(BroadcastEvent.BotAuthConfigRequest)).toHaveLength(3);
        });
    });

    it("keeps the 3 s base wait when the scoped host reports no provider", async () => {
        host.providerRegistered = false;
        const { activity, result } = await startApply();

        await advance(3000);

        expect(await result).toBe(activity);
        expect(postedEvents(BroadcastEvent.BotAuthConfigRequest)).toHaveLength(3);
        expectWaitEnded("outcome: noResponse, response: undefined, attempts: 3, waitMs: 3000, providerRegistered: false, extendedWait: false, scopedReply: true");
    });

    it("ignores replies for another card, and untagged replies once the host has replied for this card", async () => {
        host.providerRegistered = false;
        const { activity, result } = await startApply();

        deliver({ requestId: "another-card", response: false, functionIsSet: true });
        deliver({ response: false });
        await advance(3000);

        expect(await result).toBe(activity);
        expect(postedEvents(BroadcastEvent.BotAuthConfigRequest)).toHaveLength(3);
        expectWaitEnded("providerRegistered: false, extendedWait: false, scopedReply: true");
    });

    it.each([
        [false, true, "hides"],
        [true, false, "shows"]
    ])("keeps the first boolean reply (%s, then %s) and %s the card", async (first, second, outcome) => {
        host.mode = "none";
        const { activity, result } = await startApply();
        const requestId = host.cardRequestId;

        deliver({ requestId, response: undefined });
        deliver({ requestId, response: null });
        deliver({ requestId, response: "false" });
        deliver({ requestId, response: first });
        deliver({ requestId, response: first });
        deliver({ requestId, response: second });
        deliver({ response: second });
        await flushPromises();

        expect(await result).toBe(outcome === "hides" ? undefined : activity);
        expectWaitEnded(`outcome: response, response: ${first}, attempts: 1, waitMs: 0`);
        expectCleanedUp();
    });

    describe("with an older host that only answers requests with an untagged snapshot", () => {
        it.each([
            [1500, 2000, "hides"],
            [2500, 3000, "falls back"],
            [5500, 3000, "falls back"]
        ])("when the provider returns {show: false} at %i ms, ends the wait at %i ms and %s", async (atMs, endMs, outcome) => {
            host.mode = "legacy";
            const { activity, result, isSettled } = await startApply();
            completeProviderAt(atMs, false);

            await advance(endMs);

            expect(isSettled()).toBe(true);
            expect(await result).toBe(outcome === "hides" ? undefined : activity);
            expect(postedEvents(BroadcastEvent.BotAuthConfigRequest)).toHaveLength(3);
            expectWaitEnded(`waitMs: ${endMs}, providerRegistered: false, extendedWait: false, scopedReply: false`);
            expectCleanedUp();
        });
    });

    it.each([
        [undefined, true],
        [false, false],
        [true, true]
    ])("with no responder and fallbackShowSignInCard %s, shows card: %s", async (fallback, showsCard) => {
        host.mode = "none";
        const { activity, result } = await startApply(fallback);

        await advance(3000);

        expect(await result).toBe(showsCard ? activity : undefined);
        expect(postedEvents(BroadcastEvent.BotAuthConfigRequest)).toHaveLength(3);
        expectCleanedUp();
    });
});
