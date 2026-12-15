import { LogLevel, ScenarioType, TelemetryConstants, TelemetryEvent, TelemetryInput } from "./TelemetryConstants";

import { BroadcastService } from "@microsoft/omnichannel-chat-components";
import { IChatSDKLogger } from "./interfaces/IChatSDKLogger";
import { ICustomEvent } from "@microsoft/omnichannel-chat-components/lib/types/interfaces/ICustomEvent";
import { IInternalTelemetryData } from "./interfaces/IInternalTelemetryData";
import { ITelemetryEvent } from "./interfaces/ITelemetryEvents";
import { ITimer } from "../interfaces/ITimer";
import { TelemetryData } from "./definitions/Payload";
import { TelemetryHelper } from "./TelemetryHelper";
import { appInsightsLogger } from "./loggers/appInsightsLogger";
import { ariaTelemetryLogger } from "./loggers/ariaTelemetryLogger";
import { consoleLogger } from "./loggers/consoleLogger";
import { defaultAriaConfig } from "./defaultConfigs/defaultAriaConfig";
import { sanitizeSasInPayload } from "./sanitizeSasInPayload";

export class TelemetryTimers {
    public static LcwLoadToChatButtonTimer: ITimer;
    public static ProactiveChatScreenTimer: ITimer;
    public static WidgetLoadTimer: ITimer;
}

export class TelemetryManager {
    public static InternalTelemetryData: IInternalTelemetryData;
}
const loggerOwners = new Map<IChatSDKLogger, number>();
const releaseSignalEventName = "TelemetryRegistrationReleaseSignal";
const releaseFallbackMs = 5000;
let nextRegistrationId = 0;
let activeSubscribedRegistrations = 0;
const retiringRegistrations = new Set<() => void>();

const releaseQuietly = (release: () => void) => {
    try {
        release();
    } catch (error) {
        console.error("Error disposing telemetry logger:", error);
    }
};

export const RegisterLoggers = () => {
    const loggers: IChatSDKLogger[] = [];
    // The release signal crosses tabs, so the id must be unique across tabs, not only in this module.
    const registrationId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${++nextRegistrationId}`;
    let unsubscribe: (() => void) | undefined;
    let disposed = false;
    let released = false;
    let signalTimer: ReturnType<typeof setTimeout> | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const releaseOnSignal = () => releaseQuietly(release);

    const addLogger = (logger: IChatSDKLogger) => {
        loggers.push(logger);
        loggerOwners.set(logger, (loggerOwners.get(logger) ?? 0) + 1);
    };

    const registerLoggers = () => {
        if (TelemetryManager.InternalTelemetryData?.telemetryConfig?.disableConsoleLog === false ||
            TelemetryManager.InternalTelemetryData?.telemetryConfig?.telemetryDisabled === false ||
            TelemetryManager.InternalTelemetryData?.appInsightsConfig?.appInsightsDisabled === false) {
            const subscription = BroadcastService.getAnyMessage()
                .subscribe((event: ICustomEvent) => {
                    if (event?.eventName === releaseSignalEventName) {
                        if (event.payload?.registrationId === registrationId && retiringRegistrations.has(releaseOnSignal)) {
                            releaseOnSignal();
                        }
                        return;
                    }
                    if ((event as ITelemetryEvent).payload && ((event as ITelemetryEvent).eventName in TelemetryEvent)) {
                        logTelemetry(event);
                    }
                });
            unsubscribe = () => subscription.unsubscribe();
            activeSubscribedRegistrations++;
        }

        if (TelemetryManager.InternalTelemetryData?.telemetryConfig?.disableConsoleLog === false) {
            addLogger(consoleLogger());
        }

        if (TelemetryManager.InternalTelemetryData?.telemetryConfig?.telemetryDisabled === false) {
            if (TelemetryManager.InternalTelemetryData?.ariaConfig) {
                addLogger(ariaTelemetryLogger(
                    TelemetryManager.InternalTelemetryData?.ariaConfig?.ariaTelemetryKey ?? (defaultAriaConfig.ariaTelemetryKey as string),
                    TelemetryManager.InternalTelemetryData?.ariaConfig?.disableCookieUsage ?? (defaultAriaConfig.disableCookieUsage as boolean),
                    TelemetryManager.InternalTelemetryData?.ariaConfig?.collectorUriForTelemetry ?? (defaultAriaConfig.collectorUriForTelemetry as string),
                    TelemetryManager.InternalTelemetryData?.ariaConfig?.ariaTelemetryApplicationName ?? (defaultAriaConfig.ariaTelemetryApplicationName as string)));
            }

            const customLoggers = TelemetryManager.InternalTelemetryData?.telemetryConfig?.telemetryLoggers;
            if (customLoggers) {
                customLoggers.map((logger: IChatSDKLogger) => {
                    addLogger(logger);
                });
            }

            const chatConfigAppInsightsKey = TelemetryManager.InternalTelemetryData?.chatConfigAppInsightsKey;
            const appInsightsKeyFromUser = TelemetryManager.InternalTelemetryData?.appInsightsConfig?.appInsightsKey;
            // when chatConfig has AppInsightsInstrumentationKey
            if (chatConfigAppInsightsKey) {
                addLogger(appInsightsLogger(chatConfigAppInsightsKey));
            }
            // when key set through appInsightsConfig
            else if (appInsightsKeyFromUser && TelemetryManager.InternalTelemetryData?.appInsightsConfig?.appInsightsDisabled === false) {
                addLogger(appInsightsLogger(appInsightsKeyFromUser));
            }
        }

        // A newer subscribed registration delivers anything the retiring ones have not received yet.
        // Its loggers are counted before the retiring ones release, so a shared logger is not disposed.
        if (unsubscribe) {
            Array.from(retiringRegistrations).forEach(releaseRetiring => releaseRetiring());
        }
    };

    const parseInput = (payload: TelemetryData, scenarioType: ScenarioType = ScenarioType.UNDEFINED): TelemetryInput => {
        return {
            scenarioType: (scenarioType == ScenarioType.UNDEFINED) ?
                TelemetryConstants.mapEventToScenario(payload.Event as TelemetryEvent) : scenarioType,
            payload: payload
        };
    };

    const logTelemetry = (telemetryEvent: ICustomEvent) => {
        // Redact Azure SAS credentials in any URL embedded in the payload (e.g.
        // customer-supplied blob asset URLs in widget customization props) before
        // it fans out to console, Aria, AppInsights, or any custom logger.
        const sanitizedPayload = sanitizeSasInPayload(telemetryEvent?.payload);
        loggers.map((logger: IChatSDKLogger) => {
            const logLevel = (telemetryEvent as ITelemetryEvent).logLevel ?? LogLevel.INFO;
            const scenarioType = (telemetryEvent as ITelemetryEvent).payload?.scenarioType ?? ScenarioType.UNDEFINED;
            const telemetryInput = parseInput(sanitizedPayload, scenarioType);
            telemetryInput.telemetryInfo = { telemetryInfo: TelemetryHelper.buildTelemetryEvent(logLevel, telemetryInput) };
            //Do not log events without an Event Name
            if (telemetryInput?.payload?.Event) {
                if (logger.type === "appInsightsLogger" && telemetryEvent?.payload?.LogToAll !== true) {
                    return; // skip logging to AppInsights
                }
                Promise.resolve(logger.log(logLevel, telemetryInput));
            }
        });
    };
    registerLoggers();

    function release() {
        if (released) {
            return;
        }
        released = true;
        retiringRegistrations.delete(releaseOnSignal);
        clearTimeout(signalTimer);
        clearTimeout(fallbackTimer);
        const errors: unknown[] = [];
        try {
            unsubscribe?.();
        } catch (error) {
            errors.push(error);
        }
        loggers.forEach(logger => {
            const owners = loggerOwners.get(logger);
            if (owners === 1) {
                loggerOwners.delete(logger);
                try {
                    logger.dispose();
                } catch (error) {
                    errors.push(error);
                }
            } else if (owners !== undefined) {
                loggerOwners.set(logger, owners - 1);
            }
        });
        loggers.length = 0;
        if (errors.length > 0) {
            errors.slice(1).forEach(error => console.error("Error disposing telemetry logger:", error));
            throw errors[0];
        }
    }

    return () => {
        if (disposed) {
            return;
        }
        disposed = true;
        if (unsubscribe) {
            activeSubscribedRegistrations--;
        }
        if (!unsubscribe || activeSubscribedRegistrations > 0) {
            releaseQuietly(release);
            return;
        }
        // The last subscribed registration keeps delivering until the broadcast channel returns a release
        // signal. The signal is posted after the current task so cleanup events from the same unmount
        // (for example child effects that run after this parent cleanup) are queued before it.
        retiringRegistrations.add(releaseOnSignal);
        signalTimer = setTimeout(() => {
            BroadcastService.postMessage({ eventName: releaseSignalEventName, payload: { registrationId } });
        }, 0);
        fallbackTimer = setTimeout(releaseOnSignal, releaseFallbackMs);
    };
};