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
const delay = (t: number | undefined) => new Promise(resolve => setTimeout(resolve, t));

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
// Covers SSO token exchanges measured at 2.6-4.9 s. Kept short because activities are processed
// serially, so later messages wait behind the sign-in card.
export const EXTENDED_BOT_AUTH_WAIT_MS = 6000;

const fetchBotAuthConfig = async (retries: number, interval: number, fallback?: boolean, allowExtendedWait = false): Promise<any> => {
    let response: boolean | undefined;
    let providerRegistered = false;
    const startTime = Date.now();
    // One subscription for the whole wait, created before the first request so no response is missed.
    // Undefined responses mean "not ready yet" and are ignored.
    const listener = BroadcastService.getMessageByEventName(BroadcastEvent.BotAuthConfigResponse)
        .subscribe((data) => {
            if (data?.payload?.functionIsSet === true) {
                providerRegistered = true;
            }
            if (data?.payload?.response !== undefined) {
                response = data.payload.response;
            }
        });

    // Without the host's provider flag, the wait is retries x interval (3 s by default).
    const maxAttempts = () => (allowExtendedWait && providerRegistered)
        ? Math.max(retries, Math.ceil(EXTENDED_BOT_AUTH_WAIT_MS / interval))
        : retries;
    const logWaitEnded = (attempts: number, outcome: string) => {
        TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
            Event: TelemetryEvent.SetBotAuthProviderFetchConfig,
            Description: `Bot auth config wait ended. outcome: ${outcome}, response: ${response}, attempts: ${attempts}, waitMs: ${Date.now() - startTime}, providerRegistered: ${providerRegistered}, extendedWait: ${maxAttempts() > retries}`
        });
    };

    try {
        for (let attempt = 0; attempt < maxAttempts(); attempt++) {
            TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
                Event: TelemetryEvent.SetBotAuthProviderFetchConfig,
            });

            const botAuthConfigRequestEvent: ICustomEvent = { eventName: BroadcastEvent.BotAuthConfigRequest };
            BroadcastService.postMessage(botAuthConfigRequestEvent);

            // Every attempt, including the last, waits for the async response before checking.
            await delay(interval);

            if (response !== undefined) {
                logWaitEnded(attempt + 1, "response");
                return response;
            }
        }
        logWaitEnded(maxAttempts(), "noResponse");
    } finally {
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
    private allowExtendedWait: boolean;

    constructor(optionalParams: IBotAuthActivitySubscriberOptionalParams = {}) {
        this.signInCardSeen = new Set();
        this.fetchBotAuthConfigRetries = 3;
        this.fetchBotAuthConfigRetryInterval = 1000;
        // A wait the customer configured explicitly is never extended.
        this.allowExtendedWait = !optionalParams.fetchBotAuthConfigRetries && !optionalParams.fetchBotAuthConfigRetryInterval;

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
            const response = await fetchBotAuthConfig(this.fetchBotAuthConfigRetries, this.fetchBotAuthConfigRetryInterval, this.fallbackShowSignInCard, this.allowExtendedWait);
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