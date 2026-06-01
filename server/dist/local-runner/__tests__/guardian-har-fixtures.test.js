/**
 * Guardian page-2 HAR regression fixtures.
 *
 * Verifies that NetworkCapture's pure extraction (traverseForCandidateArrays)
 * turns each trimmed Workday endpoint shape into normalized { label, value }
 * candidates with the expected labels — and that the fixtures themselves carry
 * no sensitive material.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { traverseForCandidateArrays } from "../network-capture.js";
const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(here, "fixtures", "guardian");
function load(name) {
    return JSON.parse(readFileSync(join(fixtureDir, name), "utf8"));
}
function labelsOf(name) {
    const found = traverseForCandidateArrays(load(name), `/<id>/${name}`);
    return found.flatMap((f) => f.candidates.map((c) => c.label));
}
describe("Guardian HAR fixtures — NetworkCapture parsing", () => {
    it("schools?search=Buffalo → includes University at Buffalo", () => {
        const labels = labelsOf("schools-search-buffalo.json");
        expect(labels).toContain("University at Buffalo");
        expect(labels.length).toBe(5);
    });
    it("fieldsOfStudy → includes Computer Science", () => {
        expect(labelsOf("fields-of-study.json")).toContain("Computer Science");
    });
    it("degrees → includes Bachelor's Degree", () => {
        expect(labelsOf("degrees.json")).toContain("Bachelor's Degree");
    });
    it("phone countryCodes → includes both +1 countries", () => {
        const labels = labelsOf("phone-country-codes.json");
        expect(labels).toContain("United States of America (+1)");
        expect(labels).toContain("Canada (+1)");
    });
    it("sources (top level) → includes Job Board", () => {
        expect(labelsOf("sources.json")).toContain("Job Board");
    });
    it("sources/job-board (children) → includes Indeed and LinkedIn.com", () => {
        const labels = labelsOf("sources-job-board.json");
        expect(labels).toContain("Indeed");
        expect(labels).toContain("LinkedIn.com");
    });
    it("every candidate has a non-empty opaque value and label", () => {
        for (const name of readdirSync(fixtureDir).filter((f) => f.endsWith(".json"))) {
            const found = traverseForCandidateArrays(load(name), `/<id>/${name}`);
            const candidates = found.flatMap((f) => f.candidates);
            expect(candidates.length).toBeGreaterThan(0);
            for (const c of candidates) {
                expect(c.label.length).toBeGreaterThan(0);
                expect(c.value.length).toBeGreaterThan(0);
            }
        }
    });
    it("fixtures contain no cookies, auth tokens, or application/tenant IDs", () => {
        const forbidden = /cookie|authorization|bearer|token|secret|password|session|tenant|applicationId|jsessionid/i;
        for (const name of readdirSync(fixtureDir).filter((f) => f.endsWith(".json"))) {
            const raw = readFileSync(join(fixtureDir, name), "utf8");
            expect(raw).not.toMatch(forbidden);
        }
    });
});
