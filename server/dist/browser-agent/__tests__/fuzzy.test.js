import { describe, it, expect } from "vitest";
import { scoreOptionMatch, rankCandidates, autoSelect, mapSourceValue, } from "../util/fuzzy.js";
describe("fuzzy matching", () => {
    it("scores exact normalized match as 1.0", () => {
        expect(scoreOptionMatch("Computer Science", "computer science")).toBe(1);
    });
    it("scores containment between 0.7 and 0.95", () => {
        const s = scoreOptionMatch("United", "United States of America (+1)");
        expect(s).toBeGreaterThanOrEqual(0.7);
        expect(s).toBeLessThanOrEqual(0.95);
    });
    it("scores token overlap below 0.7", () => {
        const s = scoreOptionMatch("Computer Engineering", "Computer Science");
        expect(s).toBeGreaterThan(0);
        expect(s).toBeLessThan(0.7);
    });
    it("auto-selects a confident high-score candidate", () => {
        const chosen = autoSelect("United States of America (+1)", [
            "United Kingdom (+44)",
            "United States of America (+1)",
            "United Arab Emirates (+971)",
        ]);
        expect(chosen).toBe("United States of America (+1)");
    });
    it("returns null (needs_choice) for ambiguous Engineering Science", () => {
        // Acceptance test: requested "Engineering Science", candidates are close
        // engineering/science fields → no confident winner.
        const chosen = autoSelect("Engineering Science", [
            "Computer Engineering",
            "Mechanical Engineering",
            "Computer Science",
        ]);
        expect(chosen).toBeNull();
    });
    it("ranks candidates highest-first", () => {
        const ranked = rankCandidates("Computer Science", [
            "Mechanical Engineering",
            "Computer Science",
            "Computer Engineering",
        ]);
        expect(ranked[0].text).toBe("Computer Science");
        expect(ranked[0].score).toBe(1);
    });
    it("maps LinkedIn → a social Workday source option", () => {
        const mapped = mapSourceValue("LinkedIn", [
            "Advertisement",
            "Partnership",
            "Socially",
            "Website",
            "Workday",
        ]);
        expect(mapped).toBe("Socially");
    });
    it("maps Indeed → a job-board-ish option (Website)", () => {
        const mapped = mapSourceValue("Indeed", [
            "Advertisement",
            "Partnership",
            "Socially",
            "Website",
            "Workday",
        ]);
        expect(mapped).toBe("Website");
    });
});
