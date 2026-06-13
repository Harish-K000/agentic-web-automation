/**
 * Layer 7 — a bare "Apply" button is the OPENING action on Lever/Greenhouse/
 * Ashby (it reveals the form), not the final submit. Classifying it as
 * final_submit halts the run before a single field is shown.
 */
import { describe, it, expect } from "vitest";
import { classifyPrimaryAction } from "../safety-policy.js";

describe("classifyPrimaryAction", () => {
  it("treats a bare 'Apply' opener as advance, not final submit", () => {
    expect(classifyPrimaryAction("Apply")).toBe("advance");
    expect(classifyPrimaryAction("apply")).toBe("advance");
    expect(classifyPrimaryAction("Apply for this job")).toBe("advance");
  });

  it("still treats explicit submit phrases as final submit", () => {
    expect(classifyPrimaryAction("Submit Application")).toBe("final_submit");
    expect(classifyPrimaryAction("Submit")).toBe("final_submit");
    expect(classifyPrimaryAction("Submit your application")).toBe("final_submit");
  });

  it("treats Next / Continue / Save and Continue as advance", () => {
    expect(classifyPrimaryAction("Next")).toBe("advance");
    expect(classifyPrimaryAction("Continue")).toBe("advance");
    expect(classifyPrimaryAction("Save and Continue")).toBe("advance");
  });
});
