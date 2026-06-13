/**
 * Layer 3 — verifyFill used strict substring matching, so a correctly filled
 * field whose display format differs from the profile value (dates, phones)
 * was reported as a failed fill and tripped the loop guard. valuesMatch is the
 * extracted, format-tolerant comparison.
 */
import { describe, it, expect } from "vitest";
import { valuesMatch } from "../verify.js";

describe("valuesMatch", () => {
  it("matches plain substrings (existing behavior preserved)", () => {
    expect(valuesMatch("John Doe", "John")).toBe(true);
    expect(valuesMatch("San Francisco", "San Francisco")).toBe(true);
  });

  it("matches the same date written in a different format", () => {
    expect(valuesMatch("05/15/2024", "2024-05-15")).toBe(true);
    expect(valuesMatch("2024-05-15", "05/15/2024")).toBe(true);
  });

  it("matches the same phone number despite formatting/country code", () => {
    expect(valuesMatch("5551234567", "+1 555-123-4567")).toBe(true);
    expect(valuesMatch("(555) 123-4567", "5551234567")).toBe(true);
  });

  it("rejects genuinely different values", () => {
    expect(valuesMatch("New York", "California")).toBe(false);
    expect(valuesMatch("01/02/2024", "2024-05-15")).toBe(false);
  });
});
