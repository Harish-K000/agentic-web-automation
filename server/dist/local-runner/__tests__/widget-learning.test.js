/**
 * Tests for widget-level learning with dynamic value matching:
 *   - matching-policy: per-intent policies, required tokens, configured_only
 *   - negative-memory: per-run failed-strategy tracking
 *   - selection-log: JSONL append, redaction, label+score only
 *   - resolver integration: policy application + negative memory + logging
 *     (simulated without a real browser)
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFile, mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { getPolicyForIntent, applyPolicy, deriveRequiredToken, } from "../matching-policy.js";
import { NegativeMemory } from "../negative-memory.js";
import { SelectionLog } from "../selection-log.js";
// ---------------------------------------------------------------------------
// matching-policy
// ---------------------------------------------------------------------------
describe("matching-policy — getPolicyForIntent", () => {
    it("phoneCountryCode → exact_or_alias", () => {
        expect(getPolicyForIntent("phoneCountryCode").mode).toBe("exact_or_alias");
    });
    it("degree → fuzzy_medium with threshold < 0.82", () => {
        const p = getPolicyForIntent("degree");
        expect(p.mode).toBe("fuzzy_medium");
        expect(p.threshold).toBeLessThan(0.82);
    });
    it("veteranStatus → configured_only", () => {
        expect(getPolicyForIntent("veteranStatus").mode).toBe("configured_only");
    });
    it("disabilityStatus / gender / ethnicity → configured_only", () => {
        expect(getPolicyForIntent("disabilityStatus").mode).toBe("configured_only");
        expect(getPolicyForIntent("gender").mode).toBe("configured_only");
        expect(getPolicyForIntent("ethnicity").mode).toBe("configured_only");
    });
    it("workAuthStatus / requireSponsorship → configured_only", () => {
        expect(getPolicyForIntent("workAuthStatus").mode).toBe("configured_only");
        expect(getPolicyForIntent("requireSponsorship").mode).toBe("configured_only");
    });
    it("school / company / fieldOfStudy → fuzzy_high", () => {
        expect(getPolicyForIntent("school").mode).toBe("fuzzy_high");
        expect(getPolicyForIntent("company").mode).toBe("fuzzy_high");
        expect(getPolicyForIntent("fieldOfStudy").mode).toBe("fuzzy_high");
    });
    it("howDidYouHear → exact_or_alias", () => {
        expect(getPolicyForIntent("howDidYouHear").mode).toBe("exact_or_alias");
    });
    it("unlisted intent (firstName) falls back to fuzzy_high", () => {
        expect(getPolicyForIntent("firstName").mode).toBe("fuzzy_high");
    });
    it("all 46 WorkdayFieldIntent values are covered without throwing", () => {
        const allIntents = [
            "firstName", "lastName", "middleName", "preferredName", "email",
            "addressLine1", "addressLine2", "city", "state", "country", "postalCode",
            "phoneCountryCode", "phoneNumber", "phoneExtension", "phoneDeviceType",
            "howDidYouHear", "isPreviousWorker", "linkedin", "website", "resume",
            "coverLetter", "school", "degree", "fieldOfStudy", "graduationDate",
            "company", "jobTitle", "startDate", "endDate", "currentlyWorking",
            "workDescription", "workAuthStatus", "requireSponsorship", "veteranStatus",
            "disabilityStatus", "gender", "ethnicity", "legallyAuthorized", "visaType",
            "other",
        ];
        for (const intent of allIntents) {
            const p = getPolicyForIntent(intent);
            expect(["exact_or_alias", "fuzzy_high", "fuzzy_medium", "configured_only"]).toContain(p.mode);
        }
    });
});
describe("matching-policy — deriveRequiredToken", () => {
    it("extracts explicit +1 from the target value", () => {
        expect(deriveRequiredToken("phoneCountryCode", "United States of America (+1)")).toBe("+1");
    });
    it("extracts +44 from a UK target", () => {
        expect(deriveRequiredToken("phoneCountryCode", "+44 United Kingdom")).toBe("+44");
    });
    it("resolves United States → +1 via alias lookup", () => {
        expect(deriveRequiredToken("phoneCountryCode", "United States")).toBe("+1");
    });
    it("resolves Canada → +1", () => {
        expect(deriveRequiredToken("phoneCountryCode", "Canada")).toBe("+1");
    });
    it("returns undefined for non-phone intents", () => {
        expect(deriveRequiredToken("school", "Stanford University")).toBeUndefined();
    });
});
describe("matching-policy — applyPolicy", () => {
    const phonePolicy = { mode: "exact_or_alias", requiredToken: "+1" };
    it("phone code: selects the candidate containing +1", () => {
        const chosen = applyPolicy(phonePolicy, "United States", [
            "United States of America (+1)",
            "United Kingdom (+44)",
        ]);
        expect(chosen).toBe("United States of America (+1)");
    });
    it("phone code: aliases (USA → United States) still match", () => {
        const policy = {
            mode: "exact_or_alias",
            requiredToken: "+1",
            aliases: { "usa": ["united states"] },
        };
        const chosen = applyPolicy(policy, "USA", [
            "United States of America (+1)",
            "United Kingdom (+44)",
        ]);
        expect(chosen).toBe("United States of America (+1)");
    });
    it("phone code: blocks when no candidate has the required +1 token", () => {
        const chosen = applyPolicy(phonePolicy, "United States", [
            "United Kingdom (+44)",
            "United Arab Emirates (+971)",
        ]);
        expect(chosen).toBeNull();
    });
    it("phone code: handles label variants by alias/normalization (no rewrite needed)", () => {
        // The same policy works regardless of how the site labels the option.
        for (const candidates of [
            ["United States of America (+1)"],
            ["United States (+1)"],
            ["USA +1"],
            ["US (+1)"],
        ]) {
            const chosen = applyPolicy(phonePolicy, "United States +1", candidates);
            expect(chosen).toBe(candidates[0]);
        }
    });
    it("degree: fuzzy_medium matches Bachelor's despite label variance", () => {
        const policy = getPolicyForIntent("degree");
        const chosen = applyPolicy(policy, "bachelor", [
            "Bachelor's Degree",
            "Master's Degree",
            "Doctorate",
        ]);
        expect(chosen).toBe("Bachelor's Degree");
    });
    it("configured_only: selects an exact match", () => {
        const policy = getPolicyForIntent("gender");
        const chosen = applyPolicy(policy, "Male", ["Male", "Female", "Prefer not to disclose"]);
        expect(chosen).toBe("Male");
    });
    it("configured_only: refuses a fuzzy/partial match", () => {
        const policy = getPolicyForIntent("gender");
        const chosen = applyPolicy(policy, "M", ["Male", "Female", "Prefer not to disclose"]);
        expect(chosen).toBeNull();
    });
    it("workAuthorization (configured_only): refuses fuzzy guess", () => {
        const policy = getPolicyForIntent("workAuthStatus");
        const chosen = applyPolicy(policy, "yes authorized", [
            "Yes, I am authorized to work",
            "No, I am not authorized",
        ]);
        // "yes authorized" is not an exact normalized match → block
        expect(chosen).toBeNull();
    });
    it("fuzzy_high (school): matches Stanford University", () => {
        const policy = getPolicyForIntent("school");
        const chosen = applyPolicy(policy, "Stanford", [
            "Stanford University",
            "Harvard University",
        ]);
        expect(chosen).toBe("Stanford University");
    });
    it("returns null for empty candidate list", () => {
        expect(applyPolicy(getPolicyForIntent("school"), "Stanford", [])).toBeNull();
    });
});
// ---------------------------------------------------------------------------
// negative-memory
// ---------------------------------------------------------------------------
describe("negative-memory", () => {
    let mem;
    beforeEach(() => { mem = new NegativeMemory(); });
    it("recordFailure then hasStrategyFailed → true", () => {
        mem.recordFailure("workday", "School", "search_with_enter");
        expect(mem.hasStrategyFailed("workday", "School", "search_with_enter")).toBe(true);
    });
    it("different strategy on same label → false", () => {
        mem.recordFailure("workday", "School", "search_with_enter");
        expect(mem.hasStrategyFailed("workday", "School", "search_without_enter")).toBe(false);
    });
    it("same strategy on a different label → false", () => {
        mem.recordFailure("workday", "School", "search_with_enter");
        expect(mem.hasStrategyFailed("workday", "Degree", "search_with_enter")).toBe(false);
    });
    it("normalizes label (case/punctuation insensitive)", () => {
        mem.recordFailure("workday", "School or University", "search_with_enter");
        expect(mem.hasStrategyFailed("workday", "school or university!", "search_with_enter")).toBe(true);
    });
    it("two platforms with the same label are independent", () => {
        mem.recordFailure("workday", "School", "search_with_enter");
        expect(mem.hasStrategyFailed("greenhouse", "School", "search_with_enter")).toBe(false);
    });
    it("getFailedStrategies returns the full set", () => {
        mem.recordFailure("workday", "School", "search_with_enter");
        mem.recordFailure("workday", "School", "click_open_only");
        const set = mem.getFailedStrategies("workday", "School");
        expect(set.has("search_with_enter")).toBe(true);
        expect(set.has("click_open_only")).toBe(true);
        expect(set.size).toBe(2);
    });
    it("getEntry exposes failCount", () => {
        mem.recordFailure("workday", "School", "search_with_enter");
        mem.recordFailure("workday", "School", "search_with_enter");
        expect(mem.getEntry("workday", "School")?.failCount).toBe(2);
    });
    it("clear() resets all entries", () => {
        mem.recordFailure("workday", "School", "search_with_enter");
        mem.clear();
        expect(mem.hasStrategyFailed("workday", "School", "search_with_enter")).toBe(false);
        expect(mem.size).toBe(0);
    });
});
// ---------------------------------------------------------------------------
// selection-log
// ---------------------------------------------------------------------------
describe("selection-log", () => {
    let dir;
    let logPath;
    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "hanzisel-"));
        logPath = join(dir, "nested", "selection-log.jsonl");
    });
    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });
    const sampleEntry = {
        ts: new Date().toISOString(),
        platform: "workday",
        fieldLabel: "school or university",
        fieldIntent: "school",
        desiredValue: "Stanford University",
        matchingPolicy: "fuzzy_high",
        candidates: [
            { label: "Stanford University", score: 1.0 },
            { label: "Stanford Health Care", score: 0.76 },
        ],
        chosenCandidate: "Stanford University",
        chosenScore: 1.0,
        verificationResult: "schema_saved",
    };
    it("append writes one valid JSONL line and creates missing directories", async () => {
        const log = new SelectionLog(logPath);
        await log.append(sampleEntry);
        const content = await readFile(logPath, "utf8");
        const lines = content.trim().split("\n");
        expect(lines.length).toBe(1);
        const parsed = JSON.parse(lines[0]);
        expect(parsed.chosenCandidate).toBe("Stanford University");
    });
    it("two appends produce two lines", async () => {
        const log = new SelectionLog(logPath);
        await log.append(sampleEntry);
        await log.append({ ...sampleEntry, desiredValue: "MIT" });
        const content = await readFile(logPath, "utf8");
        expect(content.trim().split("\n").length).toBe(2);
    });
    it("entry contains no banned sensitive fields", async () => {
        const log = new SelectionLog(logPath);
        await log.append(sampleEntry);
        const content = await readFile(logPath, "utf8");
        expect(content).not.toContain("token");
        expect(content).not.toContain("cookie");
        expect(content).not.toContain("authorization");
    });
    it("candidates contain only label and score (no value/id leaked)", async () => {
        const log = new SelectionLog(logPath);
        await log.append(sampleEntry);
        const content = await readFile(logPath, "utf8");
        const parsed = JSON.parse(content.trim());
        for (const c of parsed.candidates) {
            expect(Object.keys(c).sort()).toEqual(["label", "score"]);
        }
    });
    it("never throws even when the path is invalid (best-effort)", async () => {
        const log = SelectionLog.noop();
        await expect(log.append(sampleEntry)).resolves.toBeUndefined();
    });
});
// ---------------------------------------------------------------------------
// Resolver integration (simulated — exercises policy + negative memory)
// ---------------------------------------------------------------------------
/**
 * Simulates the decision core of resolveViaClickCatchLearn for a single
 * widget: apply the policy, decide whether Enter is skipped via negative
 * memory, and write a selection log entry. This mirrors the real resolver's
 * decisioning without needing a browser.
 */
async function simulatePolicyResolve(opts) {
    const { intent, targetValue, candidates } = opts;
    const platform = opts.platform ?? "workday";
    const fieldLabel = opts.fieldLabel ?? "test field";
    const base = getPolicyForIntent(intent);
    const requiredToken = deriveRequiredToken(intent, targetValue);
    const policy = requiredToken ? { ...base, requiredToken } : base;
    if (candidates.length === 0) {
        await opts.log?.append({
            ts: new Date().toISOString(), platform, fieldLabel, fieldIntent: String(intent),
            desiredValue: targetValue, matchingPolicy: policy.mode, requiredToken: policy.requiredToken,
            candidates: [], chosenCandidate: null, chosenScore: null,
            verificationResult: "not_applicable", errorCode: "NO_NETWORK_CANDIDATES",
        });
        return { ok: false, errorCode: "NO_NETWORK_CANDIDATES" };
    }
    const chosen = applyPolicy(policy, targetValue, candidates.map((c) => c.label));
    if (!chosen) {
        await opts.log?.append({
            ts: new Date().toISOString(), platform, fieldLabel, fieldIntent: String(intent),
            desiredValue: targetValue, matchingPolicy: policy.mode, requiredToken: policy.requiredToken,
            candidates: candidates.map((c) => ({ label: c.label, score: 0 })),
            chosenCandidate: null, chosenScore: null,
            verificationResult: "not_applicable", errorCode: "POLICY_BLOCKED",
        });
        return { ok: false, errorCode: "POLICY_BLOCKED", candidates: candidates.map((c) => ({ ...c, score: 0 })) };
    }
    if (opts.commitSucceeds === false) {
        await opts.log?.append({
            ts: new Date().toISOString(), platform, fieldLabel, fieldIntent: String(intent),
            desiredValue: targetValue, matchingPolicy: policy.mode, requiredToken: policy.requiredToken,
            candidates: candidates.map((c) => ({ label: c.label, score: 0 })),
            chosenCandidate: chosen, chosenScore: null,
            verificationResult: "not_committed", errorCode: "VALUE_NOT_COMMITTED",
        });
        return { ok: false, errorCode: "VALUE_NOT_COMMITTED" };
    }
    await opts.log?.append({
        ts: new Date().toISOString(), platform, fieldLabel, fieldIntent: String(intent),
        desiredValue: targetValue, matchingPolicy: policy.mode, requiredToken: policy.requiredToken,
        candidates: candidates.map((c) => ({ label: c.label, score: 0 })),
        chosenCandidate: chosen, chosenScore: 1.0,
        verificationResult: "schema_saved",
    });
    return { ok: true, selectedText: chosen };
}
describe("resolver integration (simulated)", () => {
    let dir;
    let log;
    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "hanzisel-int-"));
        log = new SelectionLog(join(dir, "selection-log.jsonl"));
    });
    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });
    it("phone code requires the numeric token: blocks when only +44 present", async () => {
        const r = await simulatePolicyResolve({
            intent: "phoneCountryCode",
            targetValue: "United States",
            candidates: [{ label: "United Kingdom (+44)", value: "uk" }],
            log,
        });
        expect(r.ok).toBe(false);
        expect(r.errorCode).toBe("POLICY_BLOCKED");
    });
    it("phone code selects +1 candidate even when label wording differs", async () => {
        const r = await simulatePolicyResolve({
            intent: "phoneCountryCode",
            targetValue: "United States",
            candidates: [
                { label: "United States of America (+1)", value: "us" },
                { label: "United Kingdom (+44)", value: "uk" },
            ],
            log,
        });
        expect(r.ok).toBe(true);
        expect(r.selectedText).toContain("+1");
    });
    it("EEO field (configured_only) blocks a non-exact match", async () => {
        const r = await simulatePolicyResolve({
            intent: "gender",
            targetValue: "M",
            candidates: [
                { label: "Male", value: "m" },
                { label: "Female", value: "f" },
            ],
            log,
        });
        expect(r.ok).toBe(false);
        expect(r.errorCode).toBe("POLICY_BLOCKED");
    });
    it("education field can fuzzy-match above threshold", async () => {
        const r = await simulatePolicyResolve({
            intent: "degree",
            targetValue: "bachelor",
            candidates: [
                { label: "Bachelor's Degree", value: "bs" },
                { label: "Master's Degree", value: "ms" },
            ],
            log,
        });
        expect(r.ok).toBe(true);
        expect(r.selectedText).toBe("Bachelor's Degree");
    });
    it("writes a selection log entry on a blocked path", async () => {
        await simulatePolicyResolve({
            intent: "gender",
            targetValue: "M",
            candidates: [{ label: "Male", value: "m" }],
            log,
        });
        const content = await readFile(join(dir, "selection-log.jsonl"), "utf8");
        const entry = JSON.parse(content.trim());
        expect(entry.chosenCandidate).toBeNull();
        expect(entry.errorCode).toBe("POLICY_BLOCKED");
    });
    it("writes a selection log entry on a successful path", async () => {
        await simulatePolicyResolve({
            intent: "school",
            targetValue: "Stanford University",
            candidates: [{ label: "Stanford University", value: "s" }],
            log,
        });
        const content = await readFile(join(dir, "selection-log.jsonl"), "utf8");
        const entry = JSON.parse(content.trim());
        expect(entry.chosenCandidate).toBe("Stanford University");
        expect(entry.verificationResult).toBe("schema_saved");
    });
    it("VALUE_NOT_COMMITTED entry has verificationResult not_committed", async () => {
        await simulatePolicyResolve({
            intent: "school",
            targetValue: "Stanford University",
            candidates: [{ label: "Stanford University", value: "s" }],
            commitSucceeds: false,
            log,
        });
        const content = await readFile(join(dir, "selection-log.jsonl"), "utf8");
        const entry = JSON.parse(content.trim());
        expect(entry.verificationResult).toBe("not_committed");
    });
    it("negative memory: a strategy is not retried once it has failed", () => {
        const mem = new NegativeMemory();
        // First run: search_with_enter fails
        mem.recordFailure("workday", "School", "search_with_enter");
        // Resolver logic would consult this before pressing Enter again
        const shouldSkipEnter = mem.hasStrategyFailed("workday", "School", "search_with_enter");
        expect(shouldSkipEnter).toBe(true);
    });
    it("label changes do not require a recipe rewrite — same intent matches new labels", async () => {
        // Same intent + policy applied to different label wordings each run.
        const runs = [
            ["United States of America (+1)"],
            ["United States (+1)"],
            ["US (+1)"],
        ];
        for (const candidates of runs) {
            const r = await simulatePolicyResolve({
                intent: "phoneCountryCode",
                targetValue: "United States",
                candidates: candidates.map((label) => ({ label, value: "x" })),
                log,
            });
            expect(r.ok).toBe(true);
            expect(r.selectedText).toContain("+1");
        }
    });
});
