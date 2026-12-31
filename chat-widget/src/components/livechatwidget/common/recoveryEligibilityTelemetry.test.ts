import { ConversationState } from "../../../contexts/common/ConversationState";
import { ILiveChatWidgetContext } from "../../../contexts/common/ILiveChatWidgetContext";
import { StartChatFailureType } from "../../../contexts/common/StartChatFailureType";
import {
    RecoveryEligibilityReason,
    getRecoveryEligibilityTelemetryProperties,
    logRecoveryEligibilityTelemetry
} from "./recoveryEligibilityTelemetry";
import { TelemetryHelper } from "../../../common/telemetry/TelemetryHelper";

const createState = (
    conversationState: unknown,
    liveChatContext?: unknown,
    reconnectId?: string
): ILiveChatWidgetContext => ({
    appStates: {
        conversationState,
        reconnectId
    },
    domainStates: {
        liveChatContext
    }
} as ILiveChatWidgetContext);

describe("getRecoveryEligibilityTelemetryProperties", () => {
    it.each(Object.values(ConversationState).filter((value) => typeof value === "number"))(
        "reports reconnectId precedence without changing state %s",
        (conversationState) => {
            expect(getRecoveryEligibilityTelemetryProperties(
                createState(conversationState, { requestId: "request-id" }, "reconnect-id"),
                true
            )).toMatchObject({
                conversationState: ConversationState[conversationState as ConversationState],
                hasReconnectId: true,
                hasLiveChatContext: true,
                hasRequestId: true,
                eligible: true,
                reason: RecoveryEligibilityReason.ReconnectIdPresent
            });
        }
    );

    it("reports a cached context whose restore failed on the conversation details lookup as restorable", () => {
        const state = createState(ConversationState.Error, { requestId: "request-id" });
        state.domainStates.startChatFailureType = StartChatFailureType.ConversationDetailsRetrievalFailure;

        expect(getRecoveryEligibilityTelemetryProperties(state, true)).toMatchObject({
            conversationState: "Error",
            eligible: true,
            reason: RecoveryEligibilityReason.RetrievalFailureContextPresent
        });
    });

    it("reports the existing Active cached-context path", () => {
        expect(getRecoveryEligibilityTelemetryProperties(
            createState(ConversationState.Active, { requestId: "request-id" }),
            true
        )).toEqual({
            conversationState: "Active",
            hasReconnectId: false,
            hasLiveChatContext: true,
            hasRequestId: true,
            eligible: true,
            reason: RecoveryEligibilityReason.ActiveContextPresent
        });
    });

    it("reports Loading cached context as ineligible without changing recovery behavior", () => {
        expect(getRecoveryEligibilityTelemetryProperties(
            createState(ConversationState.Loading, { requestId: "request-id" }),
            false
        )).toEqual({
            conversationState: "Loading",
            hasReconnectId: false,
            hasLiveChatContext: true,
            hasRequestId: true,
            eligible: false,
            reason: RecoveryEligibilityReason.CachedContextNonActive
        });
    });

    it.each([
        [undefined, false],
        [null, false],
        [{}, false],
        [{ requestId: "" }, false],
        [{ requestId: "request-id" }, true]
    ])("reports cached requestId presence for context %#", (liveChatContext, hasRequestId) => {
        expect(getRecoveryEligibilityTelemetryProperties(
            createState(ConversationState.Loading, liveChatContext),
            false
        ).hasRequestId).toBe(hasRequestId);
    });

    it.each([undefined, "Active", 999])("maps malformed state %s to Unknown", (conversationState) => {
        expect(getRecoveryEligibilityTelemetryProperties(
            createState(conversationState, { requestId: "request-id" }),
            false
        )).toMatchObject({
            conversationState: "Unknown",
            eligible: false,
            reason: RecoveryEligibilityReason.CachedContextNonActive
        });
    });

    it("emits only the privacy-reviewed allowlist", () => {
        const properties = getRecoveryEligibilityTelemetryProperties(
            createState(ConversationState.Loading, { requestId: "sensitive-request-id" }),
            false
        );

        expect(Object.keys(properties).sort()).toEqual([
            "conversationState",
            "eligible",
            "hasLiveChatContext",
            "hasReconnectId",
            "hasRequestId",
            "reason"
        ]);
        expect(JSON.stringify(properties)).not.toContain("sensitive-request-id");
    });

    it("dispatches the allowlisted fields as scalar and legacy custom properties", () => {
        const telemetrySpy = jest.spyOn(TelemetryHelper, "logActionEvent")
            .mockImplementation();

        logRecoveryEligibilityTelemetry(
            createState(ConversationState.Loading, { requestId: "sensitive-request-id" }),
            false
        );

        const properties = {
            conversationState: "Loading",
            hasReconnectId: false,
            hasLiveChatContext: true,
            hasRequestId: true,
            eligible: false,
            reason: RecoveryEligibilityReason.CachedContextNonActive
        };
        expect(telemetrySpy).toHaveBeenCalledWith(expect.anything(), {
            Event: expect.anything(),
            CustomProperties: properties,
            conversationState: properties.conversationState,
            hasReconnectId: String(properties.hasReconnectId),
            hasLiveChatContext: String(properties.hasLiveChatContext),
            hasRequestId: String(properties.hasRequestId),
            eligible: String(properties.eligible),
            reason: properties.reason
        });
        expect(JSON.stringify(telemetrySpy.mock.calls)).not.toContain("sensitive-request-id");
        telemetrySpy.mockRestore();
    });

    it("does not block initialization when telemetry dispatch fails", () => {
        const telemetrySpy = jest.spyOn(TelemetryHelper, "logActionEvent")
            .mockImplementation(() => {
                throw new Error("telemetry unavailable");
            });
        const consoleSpy = jest.spyOn(console, "warn").mockImplementation();

        expect(() => logRecoveryEligibilityTelemetry(
            createState(ConversationState.Active, { requestId: "request-id" }),
            true
        )).not.toThrow();

        expect(telemetrySpy).toHaveBeenCalledTimes(1);
        consoleSpy.mockRestore();
        telemetrySpy.mockRestore();
    });
});
