/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { BroadcastEvent, LogLevel, TelemetryEvent } from "../../../../common/telemetry/TelemetryConstants";
import { IActivitySubscriber } from "./IActivitySubscriber";
import { ICustomEvent } from "@microsoft/omnichannel-chat-components/lib/types/interfaces/ICustomEvent";
import { TelemetryHelper } from "../../../../common/telemetry/TelemetryHelper";
import { IBotAuthActivitySubscriberOptionalParams } from "../../interfaces/IBotAuthActivitySubscriberOptionalParams";
import { TelemetryManager } from "../../../../common/telemetry/TelemetryManager";

const supportedSignInCardContentTypes = ["application/vnd.microsoft.card.signin", "application/vnd.microsoft.card.oauth"];
const botOauthUrlRegex = /[\S]+.botframework.com\/api\/oauth\/signin\?signin=([\S]+)/;

const extractSignInId = (signInUrl: string) => {
    const result = botOauthUrlRegex.exec(signInUrl);
    if (result && result[1]) {
        return result[1];
    }
    return "";
};

const extractSasUrl = async (attachment: any) => {
    let sasUrl = undefined;
    if (attachment && attachment.content && attachment.content.tokenPostResource && attachment.content.tokenPostResource.sasUrl) {
        sasUrl = attachment.content.tokenPostResource.sasUrl;
    }

    if (!sasUrl) {
        const signInId = extractSignInId(attachment.content.buttons[0].value);
        const getTestUrlEndpoint = `https://token.botframework.com/api/sas/gettesturl?signInId=${signInId}`;
        try {
            const response = await (window as any).fetch(getTestUrlEndpoint);
            if (response.status === 200) {
                const responseJson = await response.json();
                sasUrl = responseJson.sasUrl;
            }
        } catch {
            sasUrl = undefined;
        }
    }
    return sasUrl;
};

// Total wait when the host reports a registered bot auth token provider (`functionIsSet: true`).
// Covers SSO token exchanges measured at 2.6-4.9 s; slower exchanges still end in the fallback. Kept
// short because activities are processed serially, so later messages wait behind the sign-in card.
export const EXTENDED_BOT_AUTH_WAIT_MS = 6000;
// With default timing, one last request is sent when the wait ends, so a result the host stored during
// the last interval is still read. This is how long the widget waits for that reply.
export const FINAL_BOT_AUTH_REQUEST_GRACE_MS = 100;

const fetchBotAuthConfig = async (retries: number, interval: number, fallback: boolean | undefined, defaultTiming: boolean): Promise<any> => {
    let response: boolean | undefined;
    let providerRegistered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let endWait: () => void = () => undefined;
    const responseReceived = new Promise<void>(resolve => { endWait = resolve; });
    const startTime = Date.now();
    // One subscription for the whole wait. Only a boolean is a decision: undefined means "not ready
    // yet" and other values are ignored. The first boolean wins and ends the wait at once.
    const listener = BroadcastService.getMessageByEventName(BroadcastEvent.BotAuthConfigResponse)
        .subscribe((data) => {
            if (data?.payload?.functionIsSet === true) {
                providerRegistered = true;
            }
            if (response === undefined && typeof data?.payload?.response === "boolean") {
                response = data.payload.response;
                endWait();
            }
        });

    // Without the host's provider flag, the wait is retries x interval (3 s by default).
    const extendedAttempts = Math.max(retries, Math.ceil(EXTENDED_BOT_AUTH_WAIT_MS / interval));
    const waitFor = async (waitMs: number) => {
        await Promise.race([new Promise(resolve => { timer = setTimeout(resolve, waitMs); }), responseReceived]);
        clearTimeout(timer);
    };
    const requestAndWait = async (waitMs: number) => {
        TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
            Event: TelemetryEvent.SetBotAuthProviderFetchConfig,
        });
        const botAuthConfigRequestEvent: ICustomEvent = { eventName: BroadcastEvent.BotAuthConfigRequest };
        BroadcastService.postMessage(botAuthConfigRequestEvent);
        await waitFor(waitMs);
    };
    let attempts = 0;
    // True only if the widget kept waiting past the base final request's grace period.
    let extendedWait = false;
    const logWaitEnded = (outcome: string) => {
        TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
            Event: TelemetryEvent.SetBotAuthProviderFetchConfig,
            Description: `Bot auth config wait ended. outcome: ${outcome}, response: ${response}, attempts: ${attempts}, waitMs: ${Date.now() - startTime}, providerRegistered: ${providerRegistered}, extendedWait: ${extendedWait}`
        });
    };

    try {
        // Every regular attempt, including the last, waits up to one interval for its reply.
        while (response === undefined && attempts < retries) {
            attempts++;
            await requestAndWait(interval);
        }
        // With default timing only, read the host's result once more at the end of the base wait.
        if (response === undefined && defaultTiming) {
            attempts++;
            await requestAndWait(FINAL_BOT_AUTH_REQUEST_GRACE_MS);
            // If the host has reported a registered provider (earlier or in this reply) and there's still no
            // decision, keep polling on the same cadence up to the extended final request. The wait doesn't restart.
            if (response === undefined && providerRegistered) {
                extendedWait = true;
                await waitFor(interval - FINAL_BOT_AUTH_REQUEST_GRACE_MS);
                while (response === undefined && attempts < extendedAttempts) {
                    attempts++;
                    await requestAndWait(interval);
                }
                if (response === undefined) {
                    attempts++;
                    await requestAndWait(FINAL_BOT_AUTH_REQUEST_GRACE_MS);
                }
            }
        }
        logWaitEnded(response !== undefined ? "response" : "noResponse");
        if (response !== undefined) {
            return response;
        }
    } finally {
        clearTimeout(timer);
        listener.unsubscribe();
    }

    if (fallback !== undefined) {
        TelemetryHelper.logLoadingEvent(LogLevel.WARN, {
            Event: TelemetryEvent.SetBotAuthProviderNotFound,
            Description: `Failed to fetch bot auth config after maximum retries. Using fallback value: ${fallback}`
        });
        return fallback;
    }
    throw new Error("Failed to fetch bot auth config after maximum retries");
};

export class BotAuthActivitySubscriber implements IActivitySubscriber {
    public observer: any;
    private signInCardSeen: Set<string>;
    private fetchBotAuthConfigRetries;
    private fetchBotAuthConfigRetryInterval;
    private fallbackShowSignInCard?: boolean;
    private defaultTiming: boolean;

    constructor(optionalParams: IBotAuthActivitySubscriberOptionalParams = {}) {
        this.signInCardSeen = new Set();
        this.fetchBotAuthConfigRetries = 3;
        this.fetchBotAuthConfigRetryInterval = 1000;
        // A wait the customer configured explicitly is never extended and gets no final request.
        this.defaultTiming = !optionalParams.fetchBotAuthConfigRetries && !optionalParams.fetchBotAuthConfigRetryInterval;

        if (optionalParams.fetchBotAuthConfigRetries) {
            this.fetchBotAuthConfigRetries = optionalParams.fetchBotAuthConfigRetries;
        }

        if (optionalParams.fetchBotAuthConfigRetryInterval) {
            this.fetchBotAuthConfigRetryInterval = optionalParams.fetchBotAuthConfigRetryInterval;
        }

        this.fallbackShowSignInCard = optionalParams.fallbackShowSignInCard;

        TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
            Event: TelemetryEvent.SetBotAuthProviderFetchConfig,
            Description: `BotAuthActivitySubscriber initialized with fallbackShowSignInCard: ${optionalParams.fallbackShowSignInCard}`
        });
    }

    public applicable(activity: any): boolean {
        return (activity?.attachments?.length > 0) && activity.attachments[0] && supportedSignInCardContentTypes.indexOf(activity.attachments[0].contentType) >= 0;
    }

    public async apply(activity: any): Promise<any> {
        this.observer.next(false); // Hides card
        const attachment = activity.attachments[0];
        const signInUrl = attachment.content.buttons[0].value;
        const signInId = extractSignInId(signInUrl);

        if (!signInId) {
            TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
                Event: TelemetryEvent.BotAuthActivityUndefinedSignInId
            });
            return activity;
        }

        if (this.signInCardSeen.has(signInId)) {
            // Prevents duplicate auth
            return;
        }

        this.signInCardSeen.add(signInId);
        const sasUrl = await extractSasUrl(attachment);
        const event: ICustomEvent = { eventName: BroadcastEvent.SigninCardReceived, payload: { sasUrl, conversationId: TelemetryManager.InternalTelemetryData?.conversationId } };

        if (!sasUrl) {
            TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
                Event: TelemetryEvent.BotAuthActivityEmptySasUrl,
                Description: "SaS Url is empty",
            });
            return activity;
        } else {
            BroadcastService.postMessage(event);
        }
        try {
            const response = await fetchBotAuthConfig(this.fetchBotAuthConfigRetries, this.fetchBotAuthConfigRetryInterval, this.fallbackShowSignInCard, this.defaultTiming);
            if (response === false) {
                TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
                    Event: TelemetryEvent.SetBotAuthProviderHideCard,
                });
            } else {
                TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
                    Event: TelemetryEvent.SetBotAuthProviderDisplayCard,
                });
                return activity;
            }
        } catch(e) {
            TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
                Event: TelemetryEvent.SetBotAuthProviderNotFound,
                ExceptionDetails: e instanceof Error ? e.message : JSON.stringify(e)
            });
            //this is to ensure listener continues waiting for response
            if (this.signInCardSeen.has(signInId)) {
                this.signInCardSeen.delete(signInId);
            }
            return activity;
        }
    }

    public async next(activity: any): Promise<any> {
        if (this.applicable(activity)) {
            return await this.apply(activity);
        }
        return activity;
    }
}