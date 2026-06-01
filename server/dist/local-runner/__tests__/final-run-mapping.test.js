/**
 * Pure mappers that turn recipe-executor payload events into final-run critical
 * points + a CriticalVerifyInput. These let the live seam (mode-deps) record
 * critical screenshots and run verifyCriticalPoints without a browser.
 */
import { describe, it, expect } from "vitest";
import { criticalPointForPayload, initCriticalFacts, accumulateCriticalFacts, buildCriticalVerifyInput, } from "../final-run-mapping.js";
import { verifyCriticalPoints } from "../critical-point-verifier.js";
describe("criticalPointForPayload", () => {
    it("maps upload/email/transition/submit events to critical points", () => {
        expect(criticalPointForPayload({ type: "recipe_upload", ok: true })).toBe("file_upload_completed");
        expect(criticalPointForPayload({ type: "recipe_email_verification", ok: true })).toBe("email_verification_completed");
        expect(criticalPointForPayload({ type: "recipe_primary_action", advanced: true })).toBe("page_transition_completed");
        expect(criticalPointForPayload({ type: "recipe_final_submit_blocked" })).toBe("final_pre_submit_review");
        expect(criticalPointForPayload({ type: "recipe_run_failure" })).toBe("failure_or_repair");
    });
    it("maps failed upload/email to failure_or_repair, and ignores non-critical events", () => {
        expect(criticalPointForPayload({ type: "recipe_upload", ok: false })).toBe("failure_or_repair");
        expect(criticalPointForPayload({ type: "recipe_email_verification", ok: false })).toBe("failure_or_repair");
        // A primary action that did NOT advance is not a transition milestone.
        expect(criticalPointForPayload({ type: "recipe_primary_action", advanced: false })).toBeNull();
        expect(criticalPointForPayload({ type: "recipe_action", step: 1 })).toBeNull();
    });
});
describe("accumulateCriticalFacts", () => {
    it("accumulates upload/email/primary facts across events", () => {
        let f = initCriticalFacts();
        f = accumulateCriticalFacts(f, { type: "recipe_upload", ok: true });
        f = accumulateCriticalFacts(f, { type: "recipe_email_verification", ok: true });
        f = accumulateCriticalFacts(f, { type: "recipe_primary_action", advanced: true });
        expect(f.hadUpload).toBe(true);
        expect(f.uploadSucceeded).toBe(true);
        expect(f.emailRequired).toBe(true);
        expect(f.emailSucceeded).toBe(true);
        expect(f.hadPrimaryAction).toBe(true);
        expect(f.advanced).toBe(true);
    });
});
describe("buildCriticalVerifyInput + verifyCriticalPoints", () => {
    const completeRun = {
        ok: true,
        outcome: { status: "complete", answer: "", steps: 3 },
        metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: true },
    };
    it("a clean complete run with upload+email passes critical verification", () => {
        let f = initCriticalFacts();
        f = accumulateCriticalFacts(f, { type: "recipe_upload", ok: true });
        f = accumulateCriticalFacts(f, { type: "recipe_email_verification", ok: true });
        f = accumulateCriticalFacts(f, { type: "recipe_primary_action", advanced: true });
        const input = buildCriticalVerifyInput(f, completeRun, false);
        expect(verifyCriticalPoints(input).pass).toBe(true);
    });
    it("a run with required fields still missing fails verification", () => {
        const f = initCriticalFacts();
        const failedRun = {
            ok: false,
            outcome: { status: "blocked", answer: "", steps: 1, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "x" } },
            metrics: { skippedRequiredActions: ["First Name"], requiredMissingAfterReplay: ["First Name"], advancedAfterPrimaryAction: false },
        };
        const input = buildCriticalVerifyInput(f, failedRun, false);
        expect(verifyCriticalPoints(input).pass).toBe(false);
    });
    it("a failed upload fails verification", () => {
        let f = initCriticalFacts();
        f = accumulateCriticalFacts(f, { type: "recipe_upload", ok: false });
        f = accumulateCriticalFacts(f, { type: "recipe_primary_action", advanced: true });
        const input = buildCriticalVerifyInput(f, completeRun, false);
        expect(verifyCriticalPoints(input).pass).toBe(false);
    });
});
