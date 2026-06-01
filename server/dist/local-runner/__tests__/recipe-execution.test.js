/**
 * Tests for real recipe execution + trust/reuse:
 *   - recipe-runner calls executeRecipe(recipe), not a generic orchestrator run
 *   - recipe-executor replays Recipe.actions in order, resolving fieldIntent at
 *     runtime (live refs, never stale recipe refs)
 *   - recipe-executor blocks final submit by default; allows with permission
 *   - RecipeStore trust metadata: discovery-verified recipe reused at count 1
 *   - recordFailure de-trusts when failures dominate
 *   - repair saves trusted patched recipe metadata
 *   - trusted recipe path does not call the LLM
 *   - recipe failure identifies only the failed field/widget
 *   - recipe actions store no URL/refs
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { executeRecipe } from "../recipe-executor.js";
import { makeRecipeRunner } from "../recipe-runner.js";
import { makeDiscoveryRunner } from "../discovery-runner.js";
import { makeRepairRunner } from "../repair-runner.js";
import { Workspace } from "../workspace.js";
import { RecipeStore } from "../../browser-agent/recipes/store.js";
// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function field(over = {}) {
    return { ref: "[data-hanzi-id=1]", label: "First Name", type: "text", required: true, value: "", selected: [], disabled: false, ...over };
}
function layer(fields, over = {}) {
    return {
        url: "https://x.wd5.myworkdayjobs.com/job/1", title: "Apply", fingerprint: "fp", platform: "workday",
        hasOverlay: false, fields, buttons: [], requiredMissing: fields.length, requiredFilled: 0, ...over,
    };
}
function recipe(over = {}) {
    return {
        id: "workday:application:fp1", platform: "workday", flow: "application", stepFingerprint: "fp1",
        actions: [
            { type: "FillField", fieldIntent: "firstName" },
            { type: "FillField", fieldIntent: "lastName" },
        ],
        successCount: 1, failCount: 0, lastUsed: Date.now(), ...over,
    };
}
const noopTool = async () => ({ success: true, output: {} });
// ---------------------------------------------------------------------------
// recipe-runner uses executeRecipe (not orchestrator)
// ---------------------------------------------------------------------------
describe("recipe-runner", () => {
    it("calls executeRecipe(recipe), not a generic orchestrator run", async () => {
        let receivedRecipe = null;
        const run = makeRecipeRunner({
            executeRecipe: async (r) => { receivedRecipe = r; return { ok: true, outcome: { status: "complete", answer: "", steps: 1 } }; },
        });
        const r = recipe();
        const res = await run(r);
        expect(res.ok).toBe(true);
        expect(receivedRecipe).toBe(r); // the recipe itself was passed through
    });
    it("records a failure (de-trust path) when executeRecipe fails", async () => {
        const dir = await mkdtemp(join(tmpdir(), "hanzirr-"));
        try {
            const store = new RecipeStore(dir);
            store.saveVerifiedRecipe("workday", "application", "fp1", recipe().actions, { confidence: 0.9 });
            const run = makeRecipeRunner({
                executeRecipe: async () => ({
                    ok: false,
                    outcome: { status: "blocked", answer: "", steps: 1, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "x", field: "School" } },
                    failure: { fieldLabel: "School", blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "x" } },
                }),
                recipeStore: store,
            });
            const res = await run(recipe());
            expect(res.ok).toBe(false);
            const stored = store.getRecipe("workday", "application", "fp1");
            expect(stored.failCount).toBe(1);
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
// ---------------------------------------------------------------------------
// recipe-executor
// ---------------------------------------------------------------------------
describe("recipe-executor", () => {
    it("executes Recipe.actions in order, resolving fieldIntent to live fields", async () => {
        const order = [];
        // Stateful snapshot: fields report filled once execField has run, so the
        // final required-completeness check passes.
        const filledSet = new Set();
        const mkLive = () => layer([
            field({ ref: "[data-hanzi-id=10]", label: "First Name", value: filledSet.has("First Name") ? "Jane" : "" }),
            field({ ref: "[data-hanzi-id=11]", label: "Last Name", value: filledSet.has("Last Name") ? "Doe" : "" }),
        ]);
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => mkLive(),
            profile: { firstName: "Jane", lastName: "Doe" },
            allowFinalSubmit: false,
            execField: async (action, f) => { order.push(`${action.type}:${f.label}:${f.ref}:${action.value}`); filledSet.add(f.label); return { ok: true }; },
        };
        const res = await executeRecipe(recipe(), ctx);
        expect(res.ok).toBe(true);
        // Actions executed in recipe order, against LIVE refs, with profile values.
        expect(order).toEqual([
            "FillField:First Name:[data-hanzi-id=10]:Jane",
            "FillField:Last Name:[data-hanzi-id=11]:Doe",
        ]);
    });
    it("resolves the field ref from the live snapshot, never from the recipe", async () => {
        // The recipe carries NO ref; the live snapshot provides a fresh one.
        let usedRef = "";
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ ref: "[data-hanzi-id=99]", label: "First Name" })]),
            profile: { firstName: "Jane" },
            allowFinalSubmit: false,
            execField: async (_a, f) => { usedRef = f.ref; return { ok: true }; },
        };
        await executeRecipe(recipe({ actions: [{ type: "FillField", fieldIntent: "firstName" }] }), ctx);
        expect(usedRef).toBe("[data-hanzi-id=99]");
    });
    it("blocks final submit by default", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([], { submitButton: { ref: "[data-hanzi-id=5]", label: "Submit Application" } }),
            profile: {},
            allowFinalSubmit: false,
            clickPrimary: async () => { throw new Error("must not click final submit"); },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(res.outcome.blocker?.errorCode).toBe("FINAL_SUBMIT_CONFIRMATION_REQUIRED");
    });
    it("allows final submit only with explicit permission", async () => {
        let clicked = false;
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([], { submitButton: { ref: "[data-hanzi-id=5]", label: "Submit Application" } }),
            profile: {},
            allowFinalSubmit: true,
            clickPrimary: async () => { clicked = true; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(clicked).toBe(true);
        expect(res.ok).toBe(true);
    });
    it("advances on Next / Save and Continue without permission (not a final submit)", async () => {
        let clicked = false;
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([], { submitButton: { ref: "[data-hanzi-id=5]", label: "Save and Continue" } }),
            profile: {},
            allowFinalSubmit: false,
            clickPrimary: async () => { clicked = true; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(clicked).toBe(true);
        expect(res.ok).toBe(true);
    });
    it("identifies only the failed field/widget on failure", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "School", type: "workday_prompt" })]),
            profile: { school: "Stanford" },
            allowFinalSubmit: false,
            execField: async () => ({ ok: false, blocker: { errorCode: "AMBIGUOUS_MATCH", message: "ambiguous", field: "School" } }),
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "SearchPromptAndSelect", fieldIntent: "school" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.fieldLabel).toBe("School");
        expect(res.failure?.blocker.errorCode).toBe("AMBIGUOUS_MATCH");
    });
    it("blocks sensitive fields before filling", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Social Security Number" })]),
            profile: {},
            allowFinalSubmit: false,
            execField: async () => { throw new Error("must not fill sensitive field"); },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "FillField", fieldIntent: "other" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("SENSITIVE_DATA_REQUIRED");
    });
    it("skips an explicitly-optional field that is not present on the current page", async () => {
        let calls = 0;
        let snap = 0;
        const ctx = {
            executeTool: noopTool,
            // First Name present (fills then reports filled); Last Name never present.
            snapshot: async () => { snap++; return layer([field({ label: "First Name", value: snap > 1 ? "Jane" : "" })]); },
            profile: { firstName: "Jane", lastName: "Doe" },
            allowFinalSubmit: false,
            execField: async () => { calls++; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({
            actions: [
                { type: "FillField", fieldIntent: "firstName" },
                { type: "FillField", fieldIntent: "lastName", optional: true }, // absent + optional → skip
            ],
        }), ctx);
        expect(res.ok).toBe(true);
        expect(calls).toBe(1); // lastName field absent but optional → skipped, not failed
    });
});
// ---------------------------------------------------------------------------
// RecipeStore trust metadata
// ---------------------------------------------------------------------------
describe("RecipeStore trust", () => {
    let dir;
    let store;
    beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "hanzistore-")); store = new RecipeStore(dir); });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
    it("a discovery-verified recipe is trusted and reusable at successCount 1", () => {
        store.saveVerifiedRecipe("workday", "application", "fp1", recipe().actions, { confidence: 0.9, model: "test" });
        const got = store.getVerifiedRecipe("workday", "application", "fp1");
        expect(got).not.toBeNull();
        expect(got.successCount).toBe(1);
        expect(got.trustedForLocalUse).toBe(true);
        expect(got.createdByModel).toBe("test");
    });
    it("an untrusted recipe at successCount 1 is NOT returned by getVerifiedRecipe", () => {
        store.saveRecipe("workday", "application", "fp2", recipe().actions); // plain save, successCount 1, not trusted
        expect(store.getVerifiedRecipe("workday", "application", "fp2")).toBeNull();
    });
    it("recordFailure de-trusts when failures dominate", () => {
        store.saveVerifiedRecipe("workday", "application", "fp1", recipe().actions, { confidence: 0.9 });
        expect(store.getVerifiedRecipe("workday", "application", "fp1")).not.toBeNull();
        // successCount 1 → after 2 failures, failCount(2) > successCount(1) → de-trust
        store.recordFailure("workday", "application", "fp1");
        store.recordFailure("workday", "application", "fp1");
        const got = store.getRecipe("workday", "application", "fp1");
        expect(got.trustedForLocalUse).toBe(false);
        expect(store.getVerifiedRecipe("workday", "application", "fp1")).toBeNull();
    });
    it("count-based trust still works (successCount >= 2)", () => {
        store.saveRecipe("workday", "application", "fp3", recipe().actions); // 1
        store.saveRecipe("workday", "application", "fp3", recipe().actions); // 2
        expect(store.getVerifiedRecipe("workday", "application", "fp3")).not.toBeNull();
    });
    it("recipe actions store no URL or DOM refs", () => {
        const saved = store.saveVerifiedRecipe("workday", "application", "fp1", recipe().actions, {});
        for (const a of saved.actions) {
            const s = JSON.stringify(a);
            expect(s).not.toMatch(/https?:\/\//);
            expect(s).not.toMatch(/data-hanzi-id/);
            expect(s).not.toMatch(/\bref\b/);
        }
    });
});
// ---------------------------------------------------------------------------
// Discovery → trusted → reused by next auto run (integration with store)
// ---------------------------------------------------------------------------
describe("discovery trust + reuse", () => {
    let runDir;
    let ws;
    let storeDir;
    let store;
    beforeEach(async () => {
        runDir = await mkdtemp(join(tmpdir(), "hanzidt-"));
        ws = new Workspace(runDir);
        await ws.init();
        storeDir = await mkdtemp(join(tmpdir(), "hanzidts-"));
        store = new RecipeStore(storeDir);
    });
    afterEach(async () => {
        await rm(runDir, { recursive: true, force: true });
        await rm(storeDir, { recursive: true, force: true });
    });
    const evidence = {
        task: "apply", profileSchema: ["firstName"], platformGuess: "workday",
        url: "https://x.wd5.myworkdayjobs.com/job/1",
        visibleFields: [{ label: "First Name", type: "text", required: true }],
        visibleButtons: ["Save and Continue"], safetyPolicy: "policy",
    };
    function brainReturning(r) {
        return { async discover() { return { recipe: r, confidence: 0.9 }; }, async repair() { throw new Error("no"); } };
    }
    it("saves a verified discovered recipe as trusted so the next auto run reuses it without the LLM", async () => {
        const discovered = recipe({ successCount: 0 });
        const discover = makeDiscoveryRunner({
            brain: brainReturning(discovered),
            gatherEvidence: async () => evidence,
            replayRecipe: async () => ({ ok: true, outcome: { status: "complete", answer: "", steps: 2 }, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: false } }),
            recipeStore: store,
            workspace: ws,
            model: "test-model",
        });
        const result = await discover();
        expect(result.ok).toBe(true);
        // Now getVerifiedRecipe must return it at successCount 1 (trusted), enabling
        // the next --mode auto to pick recipe mode without another discovery call.
        const trusted = store.getVerifiedRecipe("workday", "application", "fp1");
        expect(trusted).not.toBeNull();
        expect(trusted.trustedForLocalUse).toBe(true);
        expect(trusted.createdByModel).toBe("test-model");
    });
    it("does NOT save as trusted when verification fails", async () => {
        const discovered = recipe({ successCount: 0 });
        const discover = makeDiscoveryRunner({
            brain: brainReturning(discovered),
            gatherEvidence: async () => evidence,
            replayRecipe: async () => ({ ok: false, outcome: { status: "blocked", answer: "", steps: 1, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "x" } }, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: false } }),
            recipeStore: store,
            workspace: ws,
        });
        const result = await discover();
        expect(result.ok).toBe(false);
        expect(store.getVerifiedRecipe("workday", "application", "fp1")).toBeNull();
    });
    it("logs generated adapter as advisory only (disabled_json_recipe_only)", async () => {
        const payloads = [];
        const discovered = recipe({ successCount: 0 });
        const brain = {
            async discover() { return { recipe: discovered, confidence: 0.9, generatedAdapter: "export const x = 1;" }; },
            async repair() { throw new Error("no"); },
        };
        const discover = makeDiscoveryRunner({
            brain,
            gatherEvidence: async () => evidence,
            replayRecipe: async () => ({ ok: true, outcome: { status: "complete", answer: "", steps: 1 }, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: false } }),
            recipeStore: store,
            workspace: ws,
            onPayload: (e) => payloads.push(e),
        });
        await discover();
        expect(payloads.some((p) => p.adapterExecution === "disabled_json_recipe_only")).toBe(true);
    });
});
// ---------------------------------------------------------------------------
// Repair trust metadata
// ---------------------------------------------------------------------------
describe("repair trust", () => {
    let runDir;
    let ws;
    let storeDir;
    let store;
    beforeEach(async () => {
        runDir = await mkdtemp(join(tmpdir(), "hanzir-"));
        ws = new Workspace(runDir);
        await ws.init();
        storeDir = await mkdtemp(join(tmpdir(), "hanzirs-"));
        store = new RecipeStore(storeDir);
    });
    afterEach(async () => {
        await rm(runDir, { recursive: true, force: true });
        await rm(storeDir, { recursive: true, force: true });
    });
    it("a verified patch saves trusted recipe metadata with updatedByModel", async () => {
        const failed = recipe({ successCount: 1, failCount: 2, trustedForLocalUse: false });
        const failure = { fieldLabel: "School", blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "x" } };
        const brain = {
            async discover() { throw new Error("no"); },
            async repair() { return { recipe: { ...failed, actions: failed.actions }, explanation: "fixed widget", confidence: 0.8, patchedField: "School" }; },
        };
        const repair = makeRepairRunner({
            brain,
            gatherEvidence: async () => ({
                task: "apply", profileSchema: [], platformGuess: "workday", url: "u", visibleFields: [], visibleButtons: [],
                safetyPolicy: "p", failedRecipe: failed, failure,
            }),
            replayRecipe: async () => ({ ok: true, outcome: { status: "complete", answer: "", steps: 1 }, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: true } }),
            recipeStore: store,
            workspace: ws,
            model: "repair-model",
        });
        const result = await repair(failure, failed);
        expect(result.ok).toBe(true);
        const trusted = store.getVerifiedRecipe("workday", "application", "fp1");
        expect(trusted).not.toBeNull();
        expect(trusted.trustedForLocalUse).toBe(true);
        expect(trusted.updatedByModel).toBe("repair-model");
        expect(trusted.failCount).toBe(0); // cleared on verified save
    });
});
