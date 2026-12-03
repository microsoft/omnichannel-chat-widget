import { waitFor } from "@testing-library/react";
import { LogLevel, ScenarioType, TelemetryEvent } from "../TelemetryConstants";
import type { TelemetryInput } from "../TelemetryConstants";
import { appInsightsLogger } from "../loggers/appInsightsLogger";

const mockTrackTrace = jest.fn();
const mockUnload = jest.fn();
const mockLoad = jest.fn();

jest.mock("@microsoft/applicationinsights-web", () => ({
    ApplicationInsights: jest.fn().mockImplementation(() => ({
        loadAppInsights: mockLoad,
        trackTrace: mockTrackTrace,
        unload: mockUnload
    }))
}));
jest.mock("../TelemetryHelper", () => ({
    TelemetryHelper: { logActionEvent: jest.fn() }
}));

const key = "00000000-0000-0000-0000-000000000000";
const input: TelemetryInput = {
    scenarioType: ScenarioType.LOAD,
    payload: { Event: TelemetryEvent.WidgetLoadFailed }
};

describe("AppInsights logger lifecycle", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("keeps the shared client active until the last logger is disposed and can initialize again", async () => {
        const first = appInsightsLogger(key);
        const second = appInsightsLogger(key);
        await first.log(LogLevel.ERROR, input);

        first.dispose();
        first.dispose();
        await second.log(LogLevel.ERROR, input);
        expect(mockTrackTrace).toHaveBeenCalledTimes(2);
        expect(mockUnload).not.toHaveBeenCalled();

        second.dispose();
        await waitFor(() => expect(mockUnload).toHaveBeenCalledTimes(1));

        const third = appInsightsLogger(key);
        await third.log(LogLevel.ERROR, input);
        expect(mockLoad).toHaveBeenCalledTimes(2);
        expect(mockTrackTrace).toHaveBeenCalledTimes(3);
        third.dispose();
        await waitFor(() => expect(mockUnload).toHaveBeenCalledTimes(2));
    });

    it("keeps a new owner active when the previous owner is disposed during initialization", async () => {
        const first = appInsightsLogger(key);
        const pending = first.log(LogLevel.ERROR, input);
        first.dispose();
        const second = appInsightsLogger(key);
        const active = second.log(LogLevel.ERROR, input);

        await Promise.all([pending, active]);
        expect(mockTrackTrace).toHaveBeenCalledTimes(2);
        expect(mockUnload).not.toHaveBeenCalled();
        second.dispose();
        await waitFor(() => expect(mockUnload).toHaveBeenCalledTimes(1));
    });

    it("finishes an accepted event before unloading its last disposed logger", async () => {
        const logger = appInsightsLogger(key);
        const pending = logger.log(LogLevel.ERROR, input);
        logger.dispose();

        await pending;
        expect(mockTrackTrace).toHaveBeenCalledTimes(1);
        expect(mockUnload).toHaveBeenCalledTimes(1);
    });

    it("reports an unload failure and permits a later client to initialize", async () => {
        const error = new Error("synthetic unload failure");
        const report = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            const first = appInsightsLogger(key);
            await first.log(LogLevel.ERROR, input);
            mockUnload.mockImplementationOnce(() => { throw error; });
            first.dispose();
            expect(report).toHaveBeenCalledWith("Error unloading Application Insights:", error);

            const second = appInsightsLogger(key);
            await second.log(LogLevel.ERROR, input);
            expect(mockLoad).toHaveBeenCalledTimes(2);
            second.dispose();
        } finally {
            report.mockRestore();
        }
    });
});
