/**
 * resolveValue — school name varies across ATS dropdowns ("SUNY Buffalo",
 * "University at Buffalo", "State University of New York at Buffalo"). The
 * profile carries an alias list so the agent can recognize the right option;
 * resolveValue exposes it joined for readability.
 */
import { describe, it, expect } from "vitest";
import { resolveValue } from "../value-resolver.js";

describe("resolveValue", () => {
  it("resolves the primary school", () => {
    const profile = { education: [{ school: "University at Buffalo (SUNY)" }] };
    expect(resolveValue("school", profile)).toBe("University at Buffalo (SUNY)");
  });

  it("joins an alias array with comma-space", () => {
    const profile = { education: [{ aliases: ["University at Buffalo", "SUNY Buffalo"] }] };
    expect(resolveValue("schoolAliases", profile)).toBe("University at Buffalo, SUNY Buffalo");
  });

  it("returns undefined when no alias list is present", () => {
    const profile = { education: [{ school: "X" }] };
    expect(resolveValue("schoolAliases", profile)).toBeUndefined();
  });
});
