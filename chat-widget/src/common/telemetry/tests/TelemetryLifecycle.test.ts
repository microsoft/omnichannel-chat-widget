import { BroadcastService, BroadcastServiceInitialize } from "@microsoft/omnichannel-chat-components";
import React, { useEffect } from "react";
import { render, waitFor } from "@testing-library/react";
import type { IChatSDKLogger } from "../interfaces/IChatSDKLogger";
import { LogLevel, TelemetryEvent } from "../TelemetryConstants";
import { RegisterLoggers, TelemetryManager } from "../TelemetryManager";
import { TelemetryHelper } from "../TelemetryHelper";

describe("telemetry registration lifecycle", () => {
    const disposers: (() => void)[] = [];

    beforeEach(() => {
        BroadcastServiceInitialize(`telemetry-lifecycle-${Date.now()}`);
    });

    afterEach(() => {
        disposers.splice(0).forEach(dispose => dispose());
        // A new subscribed registration releases every retiring registration, including one that a test disposed.
        const disposeSentinel = register();
        disposers.pop();
        // The last registration releases after a channel round trip or its fallback timer.
        // Fake timers run that fallback now, so cleanup does not depend on channel latency.
        jest.useFakeTimers();
        disposeSentinel();
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
        BroadcastService.disposeChannel();
    });

    function register(...loggers: IChatSDKLogger[]): () => void {
        TelemetryManager.InternalTelemetryData = {
            lcwRuntimeId: "synthetic-runtime",
            telemetryConfig: {
                disableConsoleLog: true,
                telemetryDisabled: false,
                telemetryLoggers: loggers
            }
        } as typeof TelemetryManager.InternalTelemetryData;
        const dispose = RegisterLoggers();
        disposers.push(dispose);
        return dispose;
    }

    function fail(message: string): void {
        TelemetryHelper.logLoadingEvent(LogLevel.ERROR, {
            Event: TelemetryEvent.WidgetLoadFailed,
            ExceptionDetails: { message }
        });
    }

    it("delivers a posted failure after immediate disposal", async () => {
        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const dispose = register(logger);

        fail("synthetic 401");
        dispose();

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(1));
        expect((logger.log as jest.Mock).mock.calls[0][1].payload.ExceptionDetails)
            .toEqual({ message: "synthetic 401" });
        await waitFor(() => expect(logger.dispose).toHaveBeenCalledTimes(1));
    });

    it("delivers a direct broadcast after immediate disposal", async () => {
        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const dispose = register(logger);

        BroadcastService.postMessage({
            eventName: TelemetryEvent.WidgetLoadFailed,
            payload: { Event: TelemetryEvent.WidgetLoadFailed, ExceptionDetails: { message: "direct" } }
        });
        dispose();

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(1));
        expect((logger.log as jest.Mock).mock.calls[0][1].payload.ExceptionDetails)
            .toEqual({ message: "direct" });
    });

    it("delivers the child cleanup event during whole-widget unmount", async () => {
        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const Child = () => {
            useEffect(() => () => {
                TelemetryHelper.logLoadingEvent(LogLevel.INFO, {
                    Event: TelemetryEvent.LoadingPaneUnloaded
                });
            }, []);
            return null;
        };
        const Parent = () => {
            useEffect(() => register(logger), []);
            return React.createElement(Child);
        };
        const widget = render(React.createElement(Parent));

        widget.unmount();

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(1));
        expect((logger.log as jest.Mock).mock.calls[0][1].payload.Event)
            .toBe(TelemetryEvent.LoadingPaneUnloaded);
        await waitFor(() => expect(logger.dispose).toHaveBeenCalledTimes(1));
    });

    it("logs one failure once after repeated registration and disposal", async () => {
        const retired: IChatSDKLogger[] = [];
        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        for (let i = 0; i < 26; i++) {
            const previous: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
            retired.push(previous);
            register(previous)();
        }
        register(logger);

        fail("synthetic 401");

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(1));
        retired.forEach(previous => expect(previous.log).not.toHaveBeenCalled());
    });

    it("logs two distinct failures without suppressing either", async () => {
        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        register(logger);

        fail("synthetic first 401");
        fail("synthetic second 401");

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(2));
        expect((logger.log as jest.Mock).mock.calls.map(call => call[1].payload.ExceptionDetails.message))
            .toEqual(["synthetic first 401", "synthetic second 401"]);
    });

    it("does not dispose or detach another active registration", async () => {
        const first: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const second: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const disposeFirst = register(first);
        register(second);

        disposeFirst();
        fail("synthetic 401");

        await waitFor(() => expect(second.log).toHaveBeenCalledTimes(1));
        expect(first.log).not.toHaveBeenCalled();
        expect(first.dispose).toHaveBeenCalledTimes(1);
        expect(second.dispose).not.toHaveBeenCalled();
    });

    it("keeps a shared custom logger active until its last owner disposes it", async () => {
        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const disposeFirst = register(logger);
        const disposeSecond = register(logger);

        disposeFirst();
        fail("synthetic 401");

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(1));
        expect(logger.dispose).not.toHaveBeenCalled();
        disposeSecond();
        await waitFor(() => expect(logger.dispose).toHaveBeenCalledTimes(1));
    });

    it("hands a shared logger to a newer registration without disposing it", async () => {
        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        register(logger)();
        register(logger);

        fail("synthetic 401");

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(1));
        expect(logger.dispose).not.toHaveBeenCalled();
    });

    it("reports a disposal failure from the last registration without throwing from cleanup", async () => {
        const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const broken: IChatSDKLogger = {
            log: jest.fn(),
            dispose: jest.fn(() => { throw new Error("synthetic disposal failure"); })
        };
        const other: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const dispose = register(broken, other);

        expect(dispose).not.toThrow();

        await waitFor(() => expect(other.dispose).toHaveBeenCalledTimes(1));
        expect(error).toHaveBeenCalledWith("Error disposing telemetry logger:", expect.objectContaining({
            message: "synthetic disposal failure"
        }));
        error.mockRestore();
    });

    it("ignores a release signal from another tab for a mounted registration", async () => {
        const spy = jest.spyOn(BroadcastService, "postMessage");
        register({ log: jest.fn(), dispose: jest.fn() })();
        await waitFor(() => expect(spy.mock.calls.some(([e]) => e.eventName === "TelemetryRegistrationReleaseSignal")).toBe(true));
        const signal = spy.mock.calls.find(([e]) => e.eventName === "TelemetryRegistrationReleaseSignal");
        const previousId = signal?.[0].payload.registrationId;
        spy.mockRestore();

        const logger: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        register(logger);
        // A tab with a numeric counter would give this registration the next number after the previous one.
        BroadcastService.postMessage({
            eventName: "TelemetryRegistrationReleaseSignal",
            payload: { registrationId: typeof previousId === "number" ? previousId + 1 : "foreign" }
        });
        fail("synthetic 401");

        await waitFor(() => expect(logger.log).toHaveBeenCalledTimes(1));
        expect(logger.dispose).not.toHaveBeenCalled();
    });

    it("releases remaining loggers and reports a disposal failure", async () => {
        const broken: IChatSDKLogger = {
            log: jest.fn(),
            dispose: jest.fn(() => { throw new Error("synthetic disposal failure"); })
        };
        const other: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const dispose = register(broken, other);
        const active: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        register(active);

        const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            expect(dispose).not.toThrow();
            expect(error).toHaveBeenCalledWith("Error disposing telemetry logger:", expect.objectContaining({ message: "synthetic disposal failure" }));
            expect(other.dispose).toHaveBeenCalledTimes(1);
            fail("synthetic 401");
            await waitFor(() => expect(active.log).toHaveBeenCalledTimes(1));
            expect(broken.log).not.toHaveBeenCalled();
            expect(other.log).not.toHaveBeenCalled();
        } finally {
            error.mockRestore();
        }
    });
});
