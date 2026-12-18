/* eslint-disable @typescript-eslint/no-explicit-any */
import { BotAuthActivitySubscriber, EXTENDED_BOT_AUTH_WAIT_MS, FINAL_BOT_AUTH_REQUEST_GRACE_MS } from "./BotAuthActivitySubscriber";
import { BroadcastEvent, TelemetryEvent } from "../../../../common/telemetry/TelemetryConstants";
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

// The LCW host answers only requests, with a snapshot of the result it has stored at that moment.
// "new": also reports a registered provider with functionIsSet: true. "old": no flag. "none": no responder.
type HostMode = "new" | "old" | "none";

interface IFakeHost {
    mode: HostMode;
    providerRegistered: boolean;
    // The provider's result as stored by the host, set independently of any request.
    stored?: boolean;
    replyDelayMs: number;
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

// Small steps so a reply is processed when it arrives, not at the next interval boundary.
const advance = async (ms: number, step = 50) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
        jest.advanceTimersByTime(Math.min(step, ms - elapsed));
        await flushPromises();
    }
};

describe("BotAuthActivitySubscriber", () => {
    let subscriptions: IFakeSubscription[];
    let host: IFakeHost;
    let requestTimes: number[];
    let startTime: number;

    const deliver = (payload: any) => subscriptions
        .filter(s => s.active)
        .forEach(s => s.callback({ eventName: BroadcastEvent.BotAuthConfigResponse, payload }));

    const onPost = (event: any) => {
        if (event.eventName !== BroadcastEvent.BotAuthConfigRequest) {
            return;
        }
        requestTimes.push(Date.now() - startTime);
        if (host.mode === "none") {
            return;
        }
        // Snapshot taken when the request arrives; delivered asynchronously like a BroadcastChannel message.
        const payload = host.mode === "new"
            ? { response: host.stored, functionIsSet: host.providerRegistered || undefined }
            : { response: host.stored };
        if (host.replyDelayMs > 0) {
            setTimeout(() => deliver(payload), host.replyDelayMs);
        } else {
            Promise.resolve().then(() => deliver(payload));
        }
    };

    // The provider finishes at atMs. The host only stores the result; it doesn't send it.
    const completeProviderAt = (atMs: number, show: boolean) => setTimeout(() => {
        host.stored = show;
    }, atMs);

    // The page registers its provider at atMs, so only replies to later requests carry functionIsSet.
    const registerProviderAt = (atMs: number) => {
        host.providerRegistered = false;
        setTimeout(() => {
            host.providerRegistered = true;
        }, atMs);
    };

    const postedEvents = (eventName: string) => (BroadcastService.postMessage as jest.Mock).mock.calls
        .map(([event]) => event)
        .filter(event => event.eventName === eventName);
    const requestCount = () => postedEvents(BroadcastEvent.BotAuthConfigRequest).length;

    const expectWaitEnded = (description: string) => expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        Event: TelemetryEvent.SetBotAuthProviderFetchConfig,
        Description: expect.stringContaining(description)
    }));

    const expectCleanedUp = () => {
        expect(subscriptions).toHaveLength(1);
        expect(subscriptions[0].active).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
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

    // Runs until the wait has ended and returns how long it took.
    const runToEnd = async (isSettled: () => boolean, limitMs = 8000) => {
        let elapsed = 0;
        while (!isSettled() && elapsed < limitMs) {
            await advance(50);
            elapsed += 50;
        }
        return elapsed;
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        subscriptions = [];
        requestTimes = [];
        startTime = Date.now();
        host = { mode: "new", providerRegistered: true, replyDelayMs: 0 };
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
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    it("keeps the card payload and sends untagged requests", async () => {
        const { result, isSettled } = await startApply();
        await runToEnd(isSettled);
        await result;

        expect(postedEvents(BroadcastEvent.SigninCardReceived)[0].payload).toEqual({ sasUrl: "https://example.com/sas", conversationId: "conversation-1" });
        expect(postedEvents(BroadcastEvent.BotAuthConfigRequest).every(event => event.payload === undefined)).toBe(true);
    });

    describe("with a host that reports a registered provider", () => {
        it.each([
            [false, true, undefined],
            [true, false, "card"]
        ])("reads {show: %s} stored at 5500 ms with the final request at 6 s (fallback %s)", async (show, fallback, expected) => {
            const { activity, result, isSettled } = await startApply(fallback);
            completeProviderAt(5500, show);

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBe(expected === "card" ? activity : undefined);
            expect(elapsed).toBe(EXTENDED_BOT_AUTH_WAIT_MS);
            expect(requestCount()).toBe(7);
            expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                Event: show ? TelemetryEvent.SetBotAuthProviderDisplayCard : TelemetryEvent.SetBotAuthProviderHideCard
            }));
            expectWaitEnded(`outcome: response, response: ${show}, attempts: 7, waitMs: 6000, providerRegistered: true, extendedWait: true`);
            expectCleanedUp();
        });

        it("falls back about 100 ms after the final request when there's no result", async () => {
            const { activity, result, isSettled } = await startApply();

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBe(activity);
            expect(elapsed).toBe(EXTENDED_BOT_AUTH_WAIT_MS + FINAL_BOT_AUTH_REQUEST_GRACE_MS);
            expect(requestCount()).toBe(7);
            expectWaitEnded("outcome: noResponse, response: undefined, attempts: 7, waitMs: 6100, providerRegistered: true, extendedWait: true");
            expectCleanedUp();
        });

        it("ends the wait as soon as a request returns a result", async () => {
            const { result, isSettled } = await startApply();
            completeProviderAt(1500, false);

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBeUndefined();
            expect(elapsed).toBe(2000);
            expect(requestCount()).toBe(3);
            expectCleanedUp();
        });

        it("uses a result the host already has from the first request", async () => {
            host.stored = false;
            const { result, isSettled } = await startApply();

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBeUndefined();
            expect(elapsed).toBe(0);
            expect(requestCount()).toBe(1);
            expectCleanedUp();
        });
    });

    describe("when the provider registers after the card (flag first seen in the 3 s final reply)", () => {
        it("keeps polling on the 1 s cadence and reads a decision stored at 4 s", async () => {
            registerProviderAt(2500);
            const { result, isSettled } = await startApply(true);
            completeProviderAt(4000, false);

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBeUndefined();
            expect(elapsed).toBe(4000);
            expect(requestTimes).toEqual([0, 1000, 2000, 3000, 4000]);
            expectWaitEnded("outcome: response, response: false, attempts: 5, waitMs: 4000, providerRegistered: true, extendedWait: true");
            expectCleanedUp();
        });

        it("falls back about 100 ms after the original 6 s final request when there's no decision", async () => {
            registerProviderAt(2500);
            const { activity, result, isSettled } = await startApply();

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBe(activity);
            expect(elapsed).toBe(EXTENDED_BOT_AUTH_WAIT_MS + FINAL_BOT_AUTH_REQUEST_GRACE_MS);
            expect(requestTimes).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000]);
            expectWaitEnded("outcome: noResponse, response: undefined, attempts: 7, waitMs: 6100, providerRegistered: true, extendedWait: true");
            expectCleanedUp();
        });

        it("reports no extension when the first flag and a decision arrive together on the 3 s final request", async () => {
            registerProviderAt(2500);
            const { result, isSettled } = await startApply(true);
            completeProviderAt(2500, false);

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBeUndefined();
            expect(elapsed).toBe(3000);
            expect(requestTimes).toEqual([0, 1000, 2000, 3000]);
            expectWaitEnded("outcome: response, response: false, attempts: 4, waitMs: 3000, providerRegistered: true, extendedWait: false");
            expectCleanedUp();
        });

        it("doesn't extend a wait the customer configured", async () => {
            registerProviderAt(2500);
            const { activity, result, isSettled } = await startApply(undefined, { fetchBotAuthConfigRetries: 3 });

            const elapsed = await runToEnd(isSettled);

            expect(await result).toBe(activity);
            expect(elapsed).toBe(3000);
            expect(requestTimes).toEqual([0, 1000, 2000]);
            expectWaitEnded("attempts: 3, waitMs: 3000, providerRegistered: false, extendedWait: false");
        });
    });

    it("reads a result stored at 2500 ms from an older host with the final request at 3 s", async () => {
        host.mode = "old";
        const { result, isSettled } = await startApply();
        completeProviderAt(2500, false);

        const elapsed = await runToEnd(isSettled);

        expect(await result).toBeUndefined();
        expect(elapsed).toBe(3000);
        expect(requestCount()).toBe(4);
        expectWaitEnded("outcome: response, response: false, attempts: 4, waitMs: 3000, providerRegistered: false, extendedWait: false");
        expectCleanedUp();
    });

    it("falls back when the final reply takes longer than the grace period", async () => {
        host.mode = "old";
        host.replyDelayMs = FINAL_BOT_AUTH_REQUEST_GRACE_MS + 50;
        const { activity, result, isSettled } = await startApply();
        completeProviderAt(2500, false);

        const elapsed = await runToEnd(isSettled);

        expect(await result).toBe(activity);
        expect(elapsed).toBe(3000 + FINAL_BOT_AUTH_REQUEST_GRACE_MS);

        // The late reply to the final request arrives after the wait and changes nothing.
        await advance(100);
        expect(TelemetryHelper.logLoadingEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.SetBotAuthProviderHideCard }));
        expectCleanedUp();
    });

    it.each([
        [{ fetchBotAuthConfigRetries: 3 }],
        [{ fetchBotAuthConfigRetryInterval: 1000 }],
        [{ fetchBotAuthConfigRetries: 3, fetchBotAuthConfigRetryInterval: 1000 }]
    ])("with customer timing %j, waits exactly retries x interval with no extension or final request", async (options) => {
        const { activity, result, isSettled } = await startApply(undefined, options);
        completeProviderAt(2500, false);

        const elapsed = await runToEnd(isSettled);

        expect(await result).toBe(activity);
        expect(elapsed).toBe(3000);
        expect(requestCount()).toBe(3);
        expectWaitEnded("attempts: 3, waitMs: 3000, providerRegistered: true, extendedWait: false");
        expectCleanedUp();
    });

    it.each([
        [undefined, true],
        [false, false],
        [true, true]
    ])("with no responder and fallbackShowSignInCard %s, shows card: %s after about 3.1 s", async (fallback, showsCard) => {
        host.mode = "none";
        const { activity, result, isSettled } = await startApply(fallback);

        const elapsed = await runToEnd(isSettled);

        expect(await result).toBe(showsCard ? activity : undefined);
        expect(elapsed).toBe(3000 + FINAL_BOT_AUTH_REQUEST_GRACE_MS);
        expect(requestCount()).toBe(4);
        expectCleanedUp();
    });

    it.each([
        [false, true, "hides"],
        [true, false, "shows"]
    ])("keeps the first boolean reply (%s, then %s) and %s the card at once", async (first, second, outcome) => {
        host.mode = "none";
        const { activity, result, isSettled } = await startApply();

        deliver({ response: undefined });
        deliver({ response: null });
        deliver({ response: "false" });
        deliver({ response: first });
        deliver({ response: first });
        deliver({ response: second });
        await flushPromises();

        expect(isSettled()).toBe(true);
        expect(await result).toBe(outcome === "hides" ? undefined : activity);
        expectWaitEnded(`outcome: response, response: ${first}, attempts: 1, waitMs: 0`);
        expectCleanedUp();
    });
});
