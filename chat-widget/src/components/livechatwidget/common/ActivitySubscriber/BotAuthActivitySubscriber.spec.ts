/* eslint-disable @typescript-eslint/no-explicit-any */
import { BroadcastEvent, TelemetryEvent } from "../../../../common/telemetry/TelemetryConstants";
import { BotAuthActivitySubscriber } from "./BotAuthActivitySubscriber";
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

    const startApply = async (fallbackShowSignInCard?: boolean) => {
        const subscriber = new BotAuthActivitySubscriber({ fallbackShowSignInCard });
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
});
