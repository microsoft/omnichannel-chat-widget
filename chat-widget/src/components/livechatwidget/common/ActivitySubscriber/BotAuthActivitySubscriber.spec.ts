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
    TelemetryManager: { InternalTelemetryData: {} }
}));

interface IFakeSubscription {
    callback: (data: any) => void;
    active: boolean;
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

// Step one interval at a time so each attempt's timer is scheduled before time moves past it.
const advance = async (ms: number, step = 1000) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
        jest.advanceTimersByTime(Math.min(step, ms - elapsed));
        await flushPromises();
    }
};

describe("BotAuthActivitySubscriber", () => {
    let subscriptions: IFakeSubscription[];

    const emitResponse = (response: boolean | undefined) => {
        subscriptions
            .filter(s => s.active)
            .forEach(s => s.callback({ eventName: BroadcastEvent.BotAuthConfigResponse, payload: { response } }));
    };

    const configRequestCount = () => (BroadcastService.postMessage as jest.Mock).mock.calls
        .filter(([event]) => event.eventName === BroadcastEvent.BotAuthConfigRequest).length;

    const startApply = async (fallbackShowSignInCard?: boolean, options: { fetchBotAuthConfigRetries?: number; fetchBotAuthConfigRetryInterval?: number } = {}) => {
        const subscriber = new BotAuthActivitySubscriber({ fallbackShowSignInCard, ...options });
        subscriber.observer = { next: jest.fn() };
        const activity = signInActivity();
        const result = subscriber.apply(activity);
        await flushPromises();
        return { activity, result };
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        subscriptions = [];
        (BroadcastService.getMessageByEventName as jest.Mock).mockImplementation(() => ({
            subscribe: (callback: (data: any) => void) => {
                const subscription: IFakeSubscription = { callback, active: true };
                subscriptions.push(subscription);
                return { unsubscribe: () => { subscription.active = false; } };
            }
        }));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("honors a response that arrives after the final request", async () => {
        const { result } = await startApply();

        await advance(2000);
        expect(configRequestCount()).toBe(3);

        emitResponse(false);
        await advance(1000);

        expect(await result).toBeUndefined();
        expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.SetBotAuthProviderHideCard }));
        expect(subscriptions).toHaveLength(1);
        expect(subscriptions[0].active).toBe(false);
    });

    it("ignores an undefined response and hides the card when false arrives later", async () => {
        const { result } = await startApply();

        emitResponse(undefined);
        await advance(1000);
        emitResponse(false);
        await advance(1000);

        expect(await result).toBeUndefined();
        expect(configRequestCount()).toBe(2);
        expect(subscriptions).toHaveLength(1);
        expect(subscriptions[0].active).toBe(false);
    });

    it.each([
        [undefined, true],
        [false, false],
        [true, true]
    ])("with no response and fallbackShowSignInCard %s, shows card: %s", async (fallback, showsCard) => {
        const { activity, result } = await startApply(fallback);

        await advance(3000);

        expect(await result).toBe(showsCard ? activity : undefined);
        expect(configRequestCount()).toBe(3);
        expect(subscriptions).toHaveLength(1);
        expect(subscriptions[0].active).toBe(false);
    });

    describe("when the host reports a registered provider (functionIsSet: true)", () => {
        const emitNotReady = () => subscriptions
            .filter(s => s.active)
            .forEach(s => s.callback({ eventName: BroadcastEvent.BotAuthConfigResponse, payload: { response: undefined, functionIsSet: true } }));

        it("waits up to EXTENDED_BOT_AUTH_WAIT_MS and hides the card when false arrives in that time", async () => {
            const { result } = await startApply();

            emitNotReady();
            await advance(4000);
            expect(configRequestCount()).toBe(5);

            emitResponse(false);
            await advance(1000);

            expect(await result).toBeUndefined();
            expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.SetBotAuthProviderHideCard }));
        });

        it("shows the card when the extended wait expires without an answer", async () => {
            const { activity, result } = await startApply();

            emitNotReady();
            await advance(EXTENDED_BOT_AUTH_WAIT_MS);

            expect(await result).toBe(activity);
            expect(configRequestCount()).toBe(EXTENDED_BOT_AUTH_WAIT_MS / 1000);
            expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                Description: expect.stringContaining("outcome: noResponse, response: undefined, attempts: 6, waitMs: 6000, providerRegistered: true, extendedWait: true")
            }));
        });

        it.each([
            [{ fetchBotAuthConfigRetries: 3 }],
            [{ fetchBotAuthConfigRetryInterval: 1000 }],
            [{ fetchBotAuthConfigRetries: 3, fetchBotAuthConfigRetryInterval: 1000 }]
        ])("doesn't extend a wait the customer configured: %j", async (options) => {
            const { activity, result } = await startApply(undefined, options);

            emitNotReady();
            await advance(3000);

            expect(await result).toBe(activity);
            expect(configRequestCount()).toBe(3);
        });
    });

    // The host answers response at answerAtMs, after an earlier "not ready" reply with or without the provider flag.
    it.each([
        [false, 1000, true, "hides"],
        [false, 1000, false, "hides"],
        [false, 4000, true, "hides"],
        [false, 4000, false, "falls back"],
        [false, 7000, true, "falls back"],
        [false, 7000, false, "falls back"],
        [true, 1000, true, "shows"]
    ])("host answers %s at %i ms with functionIsSet %s: %s", async (answer, answerAtMs, functionIsSet, outcome) => {
        const { activity, result } = await startApply();

        subscriptions
            .filter(s => s.active)
            .forEach(s => s.callback({ eventName: BroadcastEvent.BotAuthConfigResponse, payload: functionIsSet ? { response: undefined, functionIsSet: true } : { response: undefined } }));
        await advance(answerAtMs);
        emitResponse(answer);
        await advance(EXTENDED_BOT_AUTH_WAIT_MS);

        expect(await result).toBe(outcome === "hides" ? undefined : activity);
        expect(subscriptions.every(s => !s.active)).toBe(true);
        expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            Description: expect.stringContaining(outcome === "falls back" ? "outcome: noResponse, response: undefined" : `outcome: response, response: ${answer}`)
        }));
        if (outcome === "shows") {
            expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ Event: TelemetryEvent.SetBotAuthProviderDisplayCard }));
        }
    });

    it("keeps the 3 s base wait without the provider flag", async () => {
        const { activity, result } = await startApply();

        await advance(3000);

        expect(await result).toBe(activity);
        expect(configRequestCount()).toBe(3);
        expect(TelemetryHelper.logLoadingEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            Description: expect.stringContaining("outcome: noResponse, response: undefined, attempts: 3, waitMs: 3000, providerRegistered: false, extendedWait: false")
        }));
    });
});
