import { describe, it, expect } from "vitest";
import { computeMetrics, renderComparison } from "../engine-runner.js";
import type { StepEvent } from "../../browser-agent/types.js";
import type { TaskOutcome } from "../../browser-agent/runtime.js";

describe("engine comparison metrics (no secrets)", () => {
  const steps: StepEvent[] = [
    { step: 1, type: "perception" },
    { step: 1, type: "action", action: { type: "StartApplication" } },
    { step: 2, type: "action", action: { type: "DismissOverlay" } },
    { step: 3, type: "action", action: { type: "SelectOption", value: "United States of America (+1)" } },
    { step: 4, type: "action", action: { type: "SearchPromptAndSelect", value: "University at Buffalo" } },
    { step: 5, type: "action", action: { type: "WaitForEmailVerification" } },
  ];

  it("computes counts from the step trace", () => {
    const outcome: TaskOutcome = { status: "complete", answer: "done", steps: 5 };
    const m = computeMetrics("playwright", outcome, steps);
    expect(m.engine).toBe("playwright");
    expect(m.finalStatus).toBe("complete");
    expect(m.stepCount).toBe(5);
    expect(m.overlayBlocks).toBe(2); // StartApplication + DismissOverlay
    expect(m.virtualListScans).toBe(2); // SelectOption + SearchPromptAndSelect
    expect(m.emailVerificationUsed).toBe(true);
    expect(m.loopGuardTriggers).toBe(0);
  });

  it("flags a loop-guard stop from the blocker code", () => {
    const outcome: TaskOutcome = {
      status: "blocked",
      answer: "stuck",
      steps: 3,
      blocker: { errorCode: "LOOP_GUARD_STOPPED", message: "x" },
    };
    const m = computeMetrics("cdp", outcome, []);
    expect(m.loopGuardTriggers).toBe(1);
    expect(m.blockerCode).toBe("LOOP_GUARD_STOPPED");
  });

  it("renders a comparison table with both engines and no secret material", () => {
    const a = computeMetrics("cdp", { status: "complete", answer: "", steps: 7 }, steps);
    const b = computeMetrics("playwright", { status: "complete", answer: "", steps: 5 }, steps);
    const table = renderComparison(a, b);
    expect(table).toContain("cdp");
    expect(table).toContain("playwright");
    expect(table).toContain("final status");
    expect(table).toContain("email verification");
    // No secrets / OTP / password tokens anywhere.
    expect(table).not.toMatch(/\d{6}/);
    expect(table.toLowerCase()).not.toContain("password");
  });
});
