/**
 * Fuzzy option matching — a search query is often SHORTER than the real option
 * label (you type "United States of America", the dropdown shows "United States
 * of America (+1)"). A query that is a clean prefix of the option must score as
 * high-confidence, otherwise selection silently bails just under threshold.
 */
import { describe, it, expect } from "vitest";
import { scoreOptionMatch, autoSelect } from "../widgets.js";

describe("scoreOptionMatch", () => {
  it("treats a query that is a prefix of the option as high-confidence", () => {
    const s = scoreOptionMatch("United States of America", "United States of America (+1)");
    expect(s).toBeGreaterThan(0.9);
  });

  it("still scores an exact match as 1", () => {
    expect(scoreOptionMatch("Zimbabwe", "Zimbabwe")).toBe(1);
  });
});

describe("autoSelect — disambiguation", () => {
  it("picks the right entry when several options share a prefix", () => {
    const opts = [
      "United States Minor Outlying Islands (+1)",
      "United States of America (+1)",
    ];
    expect(autoSelect("United States of America", opts)).toBe("United States of America (+1)");
  });

  it("returns null (ambiguous) when the query is too generic to disambiguate", () => {
    const opts = [
      "United States Minor Outlying Islands (+1)",
      "United States of America (+1)",
    ];
    // bare "United States" prefixes BOTH — genuinely ambiguous, must not guess.
    expect(autoSelect("United States", opts)).toBeNull();
  });
});
