import { BroadcastService, BroadcastServiceInitialize } from "@microsoft/omnichannel-chat-components";
import { waitFor } from "@testing-library/react";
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
        expect(logger.dispose).toHaveBeenCalledTimes(1);
    });

    it("releases remaining loggers and reports a disposal failure", async () => {
        const broken: IChatSDKLogger = {
            log: jest.fn(),
            dispose: jest.fn(() => { throw new Error("synthetic disposal failure"); })
        };
        const other: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        const dispose = register(broken, other);

        expect(dispose).toThrow("synthetic disposal failure");
        expect(other.dispose).toHaveBeenCalledTimes(1);
        const active: IChatSDKLogger = { log: jest.fn(), dispose: jest.fn() };
        register(active);
        fail("synthetic 401");
        await waitFor(() => expect(active.log).toHaveBeenCalledTimes(1));
        expect(broken.log).not.toHaveBeenCalled();
        expect(other.log).not.toHaveBeenCalled();
    });
});
