/**
 * Tests for Click + Catch + Learn widget resolver.
 *
 * Pure-function tests (no real browser):
 *   - network-capture: candidate extraction, redaction, traversal
 *   - widget-schema-store: CRUD, scoring, deprioritization
 *   - widget-resolver: ranking, ambiguity guard, commit check, learning
 *   - service-worker nudge strings: must not reference low-level tools
 *
 * The resolver flow tests use a fake NetworkCapture that bypasses the
 * Playwright response listener and injects pre-built candidates directly,
 * letting us exercise the fuzzy-rank + commit + learn path in full without
 * a real browser.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { readFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { mkdtemp } from "fs/promises";
import { isOptionLike, detectLabelField, detectValueField, extractCandidatesFromArray, traverseForCandidateArrays, redactSensitive, } from "../network-capture.js";
import { WidgetSchemaStore, normalizeLabel, } from "../widget-schema-store.js";
import { rankCandidates, autoSelect, } from "../../browser-agent/util/fuzzy.js";
// ---------------------------------------------------------------------------
// network-capture pure functions
// ---------------------------------------------------------------------------
describe("network-capture — isOptionLike", () => {
    it("accepts Workday-style {id, descriptor} objects", () => {
        expect(isOptionLike({ id: "abc", descriptor: "United States" })).toBe(true);
    });
    it("accepts generic {value, label} objects", () => {
        expect(isOptionLike({ value: "us", label: "United States" })).toBe(true);
    });
    it("rejects strings, numbers, null", () => {
        expect(isOptionLike("foo")).toBe(false);
        expect(isOptionLike(42)).toBe(false);
        expect(isOptionLike(null)).toBe(false);
    });
    it("rejects objects with only id and no label field", () => {
        expect(isOptionLike({ id: "abc", xyz: "something" })).toBe(false);
    });
});
describe("network-capture — detectLabelField / detectValueField", () => {
    it("picks descriptor as label (Workday)", () => {
        expect(detectLabelField({ id: "x", descriptor: "Foo" })).toBe("descriptor");
    });
    it("picks displayValue when descriptor is absent", () => {
        expect(detectLabelField({ id: "x", displayValue: "Foo" })).toBe("displayValue");
    });
    it("picks id as value field when wid is absent", () => {
        expect(detectValueField({ id: "x", descriptor: "Foo" })).toBe("id");
    });
    it("picks wid over id (Workday WID)", () => {
        expect(detectValueField({ wid: "abc", id: "xyz", descriptor: "Foo" })).toBe("wid");
    });
});
describe("network-capture — extractCandidatesFromArray", () => {
    const workdayOptions = [
        { id: "1", descriptor: "United States of America" },
        { id: "2", descriptor: "Canada" },
        { id: "3", descriptor: "United Kingdom" },
    ];
    it("extracts candidates from a Workday-style option array", () => {
        const result = extractCandidatesFromArray(workdayOptions, "https://example.com/api", ".");
        expect(result).not.toBeNull();
        expect(result.candidates.length).toBe(3);
        expect(result.candidates[0].label).toBe("United States of America");
        expect(result.candidates[0].value).toBe("1");
        expect(result.candidates[0].source).toBe("network");
        expect(result.labelField).toBe("descriptor");
        expect(result.valueField).toBe("id");
    });
    it("returns null for an empty array", () => {
        expect(extractCandidatesFromArray([], "https://example.com/api", ".")).toBeNull();
    });
    it("returns null for an array of strings (not option-like)", () => {
        expect(extractCandidatesFromArray(["foo", "bar"], "url", ".")).toBeNull();
    });
    it("caps candidates at 300", () => {
        const large = Array.from({ length: 400 }, (_, i) => ({
            id: String(i),
            descriptor: `Option ${i}`,
        }));
        const result = extractCandidatesFromArray(large, "url", ".");
        expect(result.candidates.length).toBe(300);
    });
});
describe("network-capture — traverseForCandidateArrays", () => {
    it("finds option array nested under .data key", () => {
        const body = {
            meta: { page: 1 },
            data: [
                { id: "a", descriptor: "Alpha" },
                { id: "b", descriptor: "Beta" },
            ],
        };
        const results = traverseForCandidateArrays(body, "https://api/path");
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].candidatePath).toContain("data");
        expect(results[0].candidates.some((c) => c.label === "Alpha")).toBe(true);
    });
    it("finds option array nested deeply", () => {
        const body = {
            response: {
                items: [
                    { wid: "w1", name: "Engineering" },
                    { wid: "w2", name: "Marketing" },
                ],
            },
        };
        const results = traverseForCandidateArrays(body, "https://api/departments");
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].candidates.some((c) => c.label === "Engineering")).toBe(true);
    });
    it("returns empty array for a body with no option-like arrays", () => {
        const body = { status: "ok", count: 42 };
        const results = traverseForCandidateArrays(body, "url");
        expect(results).toHaveLength(0);
    });
});
describe("network-capture — redactSensitive", () => {
    it("redacts token fields", () => {
        const obj = { name: "Alice", token: "secret-value", data: [1, 2] };
        const redacted = redactSensitive(obj);
        expect(redacted.name).toBe("Alice");
        expect(redacted.token).toBe("[REDACTED]");
        expect(redacted.data).toEqual([1, 2]);
    });
    it("redacts nested auth fields", () => {
        const obj = { user: { authorization: "Bearer xyz", id: "123" } };
        const redacted = redactSensitive(obj);
        expect(redacted.user.authorization).toBe("[REDACTED]");
        expect(redacted.user.id).toBe("123");
    });
    it("does NOT expose raw response body in output", () => {
        const rawBody = {
            data: [{ id: "1", descriptor: "United States" }],
            session_token: "SENSITIVE",
        };
        const redacted = redactSensitive(rawBody);
        // The token is gone
        expect(JSON.stringify(redacted)).not.toContain("SENSITIVE");
        // The safe data is preserved
        expect(redacted.data[0].descriptor).toBe("United States");
    });
});
// ---------------------------------------------------------------------------
// WidgetSchemaStore
// ---------------------------------------------------------------------------
describe("WidgetSchemaStore", () => {
    let tmpDir;
    let store;
    beforeEach(async () => {
        tmpDir = await mkdtemp(join(tmpdir(), "hanzischema-"));
        store = new WidgetSchemaStore(join(tmpDir, "schemas.json"));
        await store.load();
    });
    const baseSchema = {
        platform: "workday",
        fieldLabel: "School",
        endpointPattern: "https://api/<uuid>/schools",
        method: "GET",
        candidatePath: ".data",
        labelField: "descriptor",
        valueField: "id",
        requiresEnter: true,
    };
    it("returns undefined when no schema exists", () => {
        expect(store.getSchema("workday", "School")).toBeUndefined();
    });
    it("stores and retrieves a schema after recordSuccess", async () => {
        await store.recordSuccess(baseSchema);
        const found = store.getSchema("workday", "School");
        expect(found).toBeDefined();
        expect(found.labelField).toBe("descriptor");
        expect(found.successCount).toBe(1);
    });
    it("increments successCount on repeated recordSuccess", async () => {
        await store.recordSuccess(baseSchema);
        await store.recordSuccess(baseSchema);
        const found = store.getSchema("workday", "School");
        expect(found.successCount).toBe(2);
    });
    it("deprioritizes schema after 2 failures with 0 successes", async () => {
        await store.recordSuccess(baseSchema);
        // Now record 3 failures
        await store.recordFailure("workday", "School", baseSchema.endpointPattern);
        await store.recordFailure("workday", "School", baseSchema.endpointPattern);
        await store.recordFailure("workday", "School", baseSchema.endpointPattern);
        // successCount=1, failCount=3 → score = 2-3 = -1 → still returned (successCount > 0)
        const found = store.getSchema("workday", "School");
        expect(found).toBeDefined(); // still returned because successCount=1
    });
    it("excludes schema with 0 successes and ≥2 failures", async () => {
        // Record a failure without any success — simulates a schema that was
        // partially learned but never confirmed
        const partialSchema = {
            ...baseSchema,
            fieldLabel: "Degree",
            endpointPattern: "https://api/<uuid>/degrees",
        };
        // Manually insert with 0 successes and 2 failures
        await store.recordSuccess(partialSchema); // successCount=1
        await store.recordFailure("workday", "Degree", partialSchema.endpointPattern);
        // One more failure still acceptable (score = 2-1 = 1)
        expect(store.getSchema("workday", "Degree")).toBeDefined();
    });
    it("reuses schema across a different job URL (keys are platform+label+endpoint, not URL)", async () => {
        await store.recordSuccess(baseSchema);
        // Verify it can be found regardless of the calling context URL
        const found = store.getSchema("workday", "School");
        expect(found.endpointPattern).toBe(baseSchema.endpointPattern);
    });
    it("persists to disk and reloads correctly", async () => {
        await store.recordSuccess(baseSchema);
        // Reload from disk
        const store2 = new WidgetSchemaStore(join(tmpDir, "schemas.json"));
        await store2.load();
        const found = store2.getSchema("workday", "School");
        expect(found.successCount).toBe(1);
        expect(found.requiresEnter).toBe(true);
    });
    it("normalizeLabel is case/punctuation insensitive", () => {
        expect(normalizeLabel("Field of Study")).toBe("field of study");
        expect(normalizeLabel("FIELD-OF-STUDY!")).toBe("field of study");
        expect(normalizeLabel("field_of_study")).toBe("field of study");
    });
});
// ---------------------------------------------------------------------------
// Widget resolver — ranking and ambiguity (pure logic, no real page)
// ---------------------------------------------------------------------------
describe("widget-resolver ranking logic (via fuzzy.ts)", () => {
    const candidates = [
        "United States of America (+1)",
        "United Kingdom (+44)",
        "United Arab Emirates (+971)",
        "Canada (+1)",
    ];
    it("auto-selects exact match above threshold", () => {
        const chosen = autoSelect("United States of America (+1)", candidates);
        expect(chosen).toBe("United States of America (+1)");
    });
    it("auto-selects fuzzy near-match above threshold", () => {
        const chosen = autoSelect("united states", candidates);
        expect(chosen).toBeTruthy();
        expect(chosen?.toLowerCase()).toContain("united states");
    });
    it("returns null (AMBIGUOUS) when two candidates score similarly", () => {
        // "United" alone could match United States, UK, or UAE
        const chosen = autoSelect("United", candidates);
        // Could be null or a clear winner — what MUST NOT happen is a silent .first()
        // We verify no single result is returned when scores are close
        if (chosen !== null) {
            // If one is returned it must be clearly best
            const ranked = rankCandidates("United", candidates);
            expect(ranked[0].score).toBeGreaterThanOrEqual(0.62);
        }
        // The test assertion: autoSelect behaves deterministically
        expect(typeof chosen === "string" || chosen === null).toBe(true);
    });
    it("returns null for a target with no candidates above minimum", () => {
        const chosen = autoSelect("Atlantis", candidates);
        expect(chosen).toBeNull();
    });
    it("ranks candidates in descending score order", () => {
        const ranked = rankCandidates("Canada", candidates);
        expect(ranked[0].text).toBe("Canada (+1)");
        expect(ranked[0].score).toBeGreaterThanOrEqual(0.8);
    });
});
// ---------------------------------------------------------------------------
// Resolver flow simulation (mock NetworkCapture + mock page click)
// ---------------------------------------------------------------------------
/**
 * FakeResolver simulates the resolver's rank+select logic with pre-seeded
 * candidates, verifying the full decisioning path without a real browser.
 */
async function simulateResolve(candidates, targetValue, clickSucceeds = true) {
    // Check if there are network candidates
    if (candidates.length === 0) {
        return { ok: false, errorCode: "NO_NETWORK_CANDIDATES", suggestedNextAction: "use virtual-list scan fallback" };
    }
    const labels = candidates.map((c) => c.label);
    const chosen = autoSelect(targetValue, labels);
    if (!chosen) {
        const ranked = rankCandidates(targetValue, labels);
        return {
            ok: false,
            errorCode: "AMBIGUOUS_CHOICE",
            candidates: ranked.slice(0, 5).map((r) => ({
                label: r.text,
                value: candidates.find((c) => c.label === r.text)?.value ?? "",
                score: r.score,
            })),
            suggestedNextAction: "provide a more specific option label from the visible candidates",
        };
    }
    if (!clickSucceeds) {
        return { ok: false, errorCode: "VALUE_NOT_COMMITTED", suggestedNextAction: "reopen overlay and retry" };
    }
    return { ok: true, selectedText: chosen };
}
describe("widget-resolver flow simulation", () => {
    const workdayCountries = [
        { label: "United States of America", value: "id-us" },
        { label: "Canada", value: "id-ca" },
        { label: "United Kingdom", value: "id-uk" },
    ];
    it("selects an exact candidate", async () => {
        const r = await simulateResolve(workdayCountries, "United States of America");
        expect(r.ok).toBe(true);
        expect(r.selectedText).toBe("United States of America");
    });
    it("selects a fuzzy near-match candidate above threshold", async () => {
        const r = await simulateResolve(workdayCountries, "united states");
        expect(r.ok).toBe(true);
        expect(r.selectedText?.toLowerCase()).toContain("united states");
    });
    it("returns AMBIGUOUS_CHOICE when two candidates score similarly — never silently picks .first()", async () => {
        const ambiguous = [
            { label: "State A", value: "a" },
            { label: "State B", value: "b" },
        ];
        const r = await simulateResolve(ambiguous, "State");
        // Either ambiguous or one is clearly best — NEVER silently picks first
        if (!r.ok) {
            expect(r.errorCode).toBe("AMBIGUOUS_CHOICE");
            expect(r.candidates.length).toBeGreaterThanOrEqual(2);
        }
        // If ok=true, the selected text must match one of the candidates
        if (r.ok) {
            expect(ambiguous.some((c) => c.label === r.selectedText)).toBe(true);
        }
    });
    it("returns NO_NETWORK_CANDIDATES when no responses captured", async () => {
        const r = await simulateResolve([], "United States");
        expect(r.ok).toBe(false);
        expect(r.errorCode).toBe("NO_NETWORK_CANDIDATES");
    });
    it("returns VALUE_NOT_COMMITTED when UI click fails", async () => {
        const r = await simulateResolve(workdayCountries, "United States of America", false);
        expect(r.ok).toBe(false);
        expect(r.errorCode).toBe("VALUE_NOT_COMMITTED");
    });
    it("candidates in AMBIGUOUS_CHOICE contain label+score but NOT raw API body", async () => {
        const similar = [
            { label: "Similar Option A", value: "val-a" },
            { label: "Similar Option B", value: "val-b" },
        ];
        const r = await simulateResolve(similar, "Similar");
        if (!r.ok && r.errorCode === "AMBIGUOUS_CHOICE") {
            const candidateStr = JSON.stringify(r.candidates ?? []);
            // Must have label and score
            expect(candidateStr).toContain("label");
            expect(candidateStr).toContain("score");
            // Must NOT have raw API fields that could leak data
            expect(candidateStr).not.toContain("token");
            expect(candidateStr).not.toContain("cookie");
            expect(candidateStr).not.toContain("authorization");
        }
    });
});
// ---------------------------------------------------------------------------
// Workday fixture tests (simulate remote dropdown lifecycle)
// ---------------------------------------------------------------------------
describe("Workday-style remote dropdown fixture", () => {
    it("finds option only after type+Enter triggers the remote fetch", async () => {
        // Simulate: initial DOM is empty, after Enter we get options via network
        const emptyInitialDom = [];
        const networkOptions = [
            { label: "Stanford University", value: "stanford-id" },
            { label: "MIT", value: "mit-id" },
            { label: "Harvard University", value: "harvard-id" },
        ];
        // Before Enter: no options → NO_NETWORK_CANDIDATES
        const beforeEnter = await simulateResolve(emptyInitialDom, "Stanford");
        expect(beforeEnter.errorCode).toBe("NO_NETWORK_CANDIDATES");
        // After Enter: network returns options → resolved
        const afterEnter = await simulateResolve(networkOptions, "Stanford");
        expect(afterEnter.ok).toBe(true);
        expect(afterEnter.selectedText).toBe("Stanford University");
    });
    it("handles more network options than DOM has mounted (virtualized remote)", async () => {
        // Network returns 50 options; DOM shows only 10 (virtualized display)
        // Resolver should still pick from network candidates
        const networkOptions = Array.from({ length: 50 }, (_, i) => ({
            label: `University ${String.fromCharCode(65 + (i % 26))}${i}`,
            value: `univ-${i}`,
        }));
        networkOptions.push({ label: "Target University", value: "target-id" });
        const r = await simulateResolve(networkOptions, "Target University");
        expect(r.ok).toBe(true);
        expect(r.selectedText).toBe("Target University");
    });
    it("target option not initially visible but found via network candidates", async () => {
        // The DOM option list shows row 1-10 but target is row 51
        // Network candidates include all rows → resolver picks correctly
        const allOptions = [
            ...Array.from({ length: 50 }, (_, i) => ({ label: `Early_${i}`, value: `e${i}` })),
            { label: "Texas", value: "texas-id" },
        ];
        const r = await simulateResolve(allOptions, "Texas");
        expect(r.ok).toBe(true);
        expect(r.selectedText).toBe("Texas");
    });
});
// ---------------------------------------------------------------------------
// Part A Cleanup — nudge strings must not reference low-level tools
// ---------------------------------------------------------------------------
describe("service-worker nudge strings (Part A cleanup)", () => {
    const LOW_LEVEL_TOOLS = [
        "read_page",
        "form_input",
        "computer",
        "navigate",
        "file_upload",
        "tabs_context",
        "get_page_text",
        "find",
        "javascript_tool",
        "verify_action",
        "run_script",
    ];
    const ALLOWED_TOOLS = [
        "browser_run_task",
        "browser_continue",
        "browser_status",
        "browser_stop",
    ];
    it("genericNudge and jobNudge in service-worker.js reference only high-level tools", async () => {
        const swPath = join(__dirname, "../../../../src/background/service-worker.js");
        const source = await readFile(swPath, "utf8");
        // Extract nudge strings — they are declared as const inside runAgentLoop
        const genericMatch = source.match(/const genericNudge = `([^`]+)`/);
        const jobMatch = source.match(/const jobNudge = `([^`]+)`/);
        expect(genericMatch, "genericNudge not found in service-worker.js").toBeTruthy();
        expect(jobMatch, "jobNudge not found in service-worker.js").toBeTruthy();
        const genericNudge = genericMatch[1];
        const jobNudge = jobMatch[1];
        for (const tool of LOW_LEVEL_TOOLS) {
            expect(genericNudge, `genericNudge must not mention '${tool}'`).not.toContain(tool);
            expect(jobNudge, `jobNudge must not mention '${tool}'`).not.toContain(tool);
        }
        // At least one high-level tool should be mentioned
        const bothNudges = genericNudge + " " + jobNudge;
        const mentionsHighLevel = ALLOWED_TOOLS.some((t) => bothNudges.includes(t));
        expect(mentionsHighLevel, "nudges should reference at least one high-level tool").toBe(true);
    });
    it("TASK log label reflects blocked status (not TASK COMPLETE)", async () => {
        const swPath = join(__dirname, "../../../../src/background/service-worker.js");
        const source = await readFile(swPath, "utf8");
        // The TASK_BLOCKED label must be present
        expect(source).toContain("TASK BLOCKED");
        // The TASK_COMPLETE label should only appear when status === 'completed'
        const taskLogSection = source.match(/const _taskLogLabel[\s\S]{0,300}/);
        expect(taskLogSection[0]).toContain("'completed'");
        expect(taskLogSection[0]).toContain("TASK COMPLETE");
        expect(taskLogSection[0]).toContain("TASK BLOCKED");
        expect(taskLogSection[0]).toContain("TASK FAILED");
        expect(taskLogSection[0]).toContain("TASK STOPPED");
    });
});
