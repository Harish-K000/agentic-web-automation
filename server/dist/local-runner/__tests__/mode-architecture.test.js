/**
 * Tests for the Webwright-style local-runner mode architecture:
 *   - mode parsing
 *   - mode-router state machine (auto / recipe / discover / repair / orchestrator)
 *   - workspace artifacts + redaction
 *   - per-run selection log path
 *   - safety policy (final submit, sensitive fields)
 *   - NO_NETWORK_CANDIDATES surfaces explicitly (not silent)
 *   - discovery runner writes artifacts + logs payloads, saves only if verified
 *
 * Browser + LLM are faked; the state machine and runners are exercised in full.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFile, mkdtemp, rm, readdir } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { parseMode } from "../recipe-types.js";
import { runModeRouter } from "../mode-router.js";
import { Workspace } from "../workspace.js";
import { makeDiscoveryRunner } from "../discovery-runner.js";
import { verifyRecipeRun } from "../recipe-verifier.js";
import { classifyPrimaryAction, isFinalSubmitAllowed, checkSensitiveField, finalSubmitBlocker, } from "../safety-policy.js";
import { resolveViaClickCatchLearn } from "../widget-resolver.js";
import { WidgetSchemaStore } from "../widget-schema-store.js";
// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function makeRecipe(over = {}) {
    return {
        id: "workday:application:fp1",
        platform: "workday",
        flow: "application",
        stepFingerprint: "fp1",
        actions: [{ type: "FillField", fieldIntent: "firstName" }],
        successCount: 2,
        failCount: 0,
        lastUsed: Date.now(),
        ...over,
    };
}
const COMPLETE = { status: "complete", answer: "done", steps: 3 };
const BLOCKED_FINAL = {
    status: "blocked", answer: "", steps: 2,
    blocker: { errorCode: "FINAL_SUBMIT_CONFIRMATION_REQUIRED", message: "approve?" },
};
const BLOCKED_WIDGET = {
    status: "blocked", answer: "", steps: 2,
    blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "School did not commit", field: "School" },
};
/** Build ModeDeps with sane defaults; override per test. */
function makeDeps(over = {}) {
    const calls = { loadTrustedRecipe: 0, runRecipe: 0, discover: 0, repair: 0, runOrchestrator: 0 };
    const base = {
        loadTrustedRecipe: async () => { calls.loadTrustedRecipe++; return null; },
        runRecipe: async () => { calls.runRecipe++; return { ok: true, outcome: COMPLETE }; },
        discover: async () => { calls.discover++; return { ok: true, recipe: makeRecipe(), outcome: COMPLETE }; },
        repair: async () => { calls.repair++; return { ok: true, recipe: makeRecipe(), outcome: COMPLETE }; },
        runOrchestrator: async () => { calls.runOrchestrator++; return COMPLETE; },
        emit: () => { },
    };
    return Object.assign({ ...base, ...over }, { calls });
}
// ---------------------------------------------------------------------------
// parseMode
// ---------------------------------------------------------------------------
describe("parseMode", () => {
    it("defaults to auto when missing or invalid", () => {
        expect(parseMode(undefined)).toBe("auto");
        expect(parseMode("")).toBe("auto");
        expect(parseMode("bogus")).toBe("auto");
    });
    it("accepts all valid modes (case-insensitive)", () => {
        expect(parseMode("discover")).toBe("discover");
        expect(parseMode("RECIPE")).toBe("recipe");
        expect(parseMode(" repair ")).toBe("repair");
        expect(parseMode("orchestrator")).toBe("orchestrator");
        expect(parseMode("auto")).toBe("auto");
        expect(parseMode("explore")).toBe("explore");
        expect(parseMode("autopilot")).toBe("autopilot");
    });
});
// ---------------------------------------------------------------------------
// mode-router state machine
// ---------------------------------------------------------------------------
describe("mode-router — auto", () => {
    it("chooses recipe mode when a trusted recipe exists", async () => {
        const deps = makeDeps({ loadTrustedRecipe: async () => makeRecipe() });
        const r = await runModeRouter("auto", deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.runRecipe).toBe(1);
        expect(deps.calls.discover).toBe(0);
    });
    it("chooses discover mode when no trusted recipe exists", async () => {
        const deps = makeDeps({ loadTrustedRecipe: async () => null });
        const r = await runModeRouter("auto", deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.discover).toBe(1);
        expect(deps.calls.runRecipe).toBe(0);
    });
    it("enters repair mode when a recipe fails on a (non-safety) widget", async () => {
        const deps = makeDeps({
            loadTrustedRecipe: async () => makeRecipe(),
            runRecipe: async () => ({ ok: false, outcome: BLOCKED_WIDGET, failure: { fieldLabel: "School", blocker: BLOCKED_WIDGET.blocker } }),
        });
        const r = await runModeRouter("auto", deps);
        expect(deps.calls.repair).toBe(1);
        expect(r.status).toBe("complete"); // repair fake succeeds
    });
    it("returns a blocker when repair fails", async () => {
        const deps = makeDeps({
            loadTrustedRecipe: async () => makeRecipe(),
            runRecipe: async () => ({ ok: false, outcome: BLOCKED_WIDGET, failure: { fieldLabel: "School", blocker: BLOCKED_WIDGET.blocker } }),
            repair: async () => ({ ok: false, blocker: { errorCode: "REPAIR_FAILED", message: "could not patch" } }),
        });
        const r = await runModeRouter("auto", deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("REPAIR_FAILED");
    });
    it("returns a blocker when discovery fails (no silent fallback)", async () => {
        const deps = makeDeps({
            loadTrustedRecipe: async () => null,
            discover: async () => ({ ok: false, blocker: { errorCode: "DISCOVERY_FAILED", message: "no recipe" } }),
        });
        const r = await runModeRouter("auto", deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("DISCOVERY_FAILED");
        expect(deps.calls.repair).toBe(0);
    });
    it("does NOT auto-repair a safety-sensitive failure (final submit)", async () => {
        const deps = makeDeps({
            loadTrustedRecipe: async () => makeRecipe(),
            runRecipe: async () => ({ ok: false, outcome: BLOCKED_FINAL, failure: { blocker: BLOCKED_FINAL.blocker } }),
        });
        const r = await runModeRouter("auto", deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("FINAL_SUBMIT_CONFIRMATION_REQUIRED");
        expect(deps.calls.repair).toBe(0);
    });
    it("trusted recipe runs deterministically without invoking the LLM brain", async () => {
        // discover/repair would throw if called — proving recipe mode is LLM-free.
        const deps = makeDeps({
            loadTrustedRecipe: async () => makeRecipe(),
            discover: async () => { throw new Error("LLM must not be called for a trusted recipe"); },
            repair: async () => { throw new Error("LLM must not be called for a trusted recipe"); },
            runRecipe: async () => ({ ok: true, outcome: COMPLETE }),
        });
        const r = await runModeRouter("auto", deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.discover).toBe(0);
        expect(deps.calls.repair).toBe(0);
    });
    it("emits explicit transition events", async () => {
        const events = [];
        const deps = makeDeps({ loadTrustedRecipe: async () => makeRecipe(), emit: (e) => events.push(e.phase) });
        await runModeRouter("auto", deps);
        expect(events).toContain("router:start");
        expect(events).toContain("auto:recipe");
    });
});
describe("mode-router — recipe / discover / repair / orchestrator", () => {
    it("recipe mode returns NO_TRUSTED_RECIPE when none exists", async () => {
        const deps = makeDeps({ loadTrustedRecipe: async () => null });
        const r = await runModeRouter("recipe", deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("NO_TRUSTED_RECIPE");
        expect(deps.calls.discover).toBe(0); // recipe mode never falls back to discover
    });
    it("recipe mode does NOT auto-repair on failure (returns blocker)", async () => {
        const deps = makeDeps({
            loadTrustedRecipe: async () => makeRecipe(),
            runRecipe: async () => ({ ok: false, outcome: BLOCKED_WIDGET, failure: { fieldLabel: "School", blocker: BLOCKED_WIDGET.blocker } }),
        });
        const r = await runModeRouter("recipe", deps);
        expect(r.status).toBe("blocked");
        expect(deps.calls.repair).toBe(0);
    });
    it("discover mode failure returns a structured blocker", async () => {
        const deps = makeDeps({ discover: async () => ({ ok: false }) });
        const r = await runModeRouter("discover", deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("DISCOVERY_FAILED");
    });
    it("orchestrator mode runs the deterministic path", async () => {
        const deps = makeDeps();
        const r = await runModeRouter("orchestrator", deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.runOrchestrator).toBe(1);
    });
});
// ---------------------------------------------------------------------------
// safety policy
// ---------------------------------------------------------------------------
describe("safety-policy", () => {
    it("classifies Next / Save and Continue as advance", () => {
        expect(classifyPrimaryAction("Next")).toBe("advance");
        expect(classifyPrimaryAction("Save and Continue")).toBe("advance");
        expect(classifyPrimaryAction("Continue")).toBe("advance");
        expect(classifyPrimaryAction("Review")).toBe("advance");
    });
    it("classifies Submit Application as final_submit", () => {
        expect(classifyPrimaryAction("Submit Application")).toBe("final_submit");
        expect(classifyPrimaryAction("Submit")).toBe("final_submit");
    });
    it("final submit is blocked by default (no permission)", () => {
        expect(isFinalSubmitAllowed({}, undefined)).toBe(false);
        expect(isFinalSubmitAllowed({ firstName: "Jane" }, "apply to job")).toBe(false);
    });
    it("final submit allowed only with explicit autoSubmit permission", () => {
        expect(isFinalSubmitAllowed({ autoSubmit: true })).toBe(true);
        expect(isFinalSubmitAllowed({ autoSubmit: "true" })).toBe(true);
        expect(isFinalSubmitAllowed({ preferences: { autoSubmit: true } })).toBe(true);
        expect(isFinalSubmitAllowed({}, "autoSubmit: true")).toBe(true);
        expect(isFinalSubmitAllowed({}, "you may submit the application")).toBe(true);
    });
    it("finalSubmitBlocker has the right error code", () => {
        expect(finalSubmitBlocker("5 fields filled").errorCode).toBe("FINAL_SUBMIT_CONFIRMATION_REQUIRED");
    });
    it("blocks sensitive fields (SSN, payment, government ID, CAPTCHA)", () => {
        expect(checkSensitiveField("Social Security Number")?.errorCode).toBe("SENSITIVE_DATA_REQUIRED");
        expect(checkSensitiveField("Credit card number")?.errorCode).toBe("SENSITIVE_DATA_REQUIRED");
        expect(checkSensitiveField("Passport number")?.errorCode).toBe("SENSITIVE_DATA_REQUIRED");
        expect(checkSensitiveField("Please complete the CAPTCHA")?.errorCode).toBe("USER_INPUT_REQUIRED");
    });
    it("does not block normal fields", () => {
        expect(checkSensitiveField("First Name")).toBeNull();
        expect(checkSensitiveField("Email Address")).toBeNull();
        expect(checkSensitiveField("School")).toBeNull();
    });
});
// ---------------------------------------------------------------------------
// recipe-verifier
// ---------------------------------------------------------------------------
describe("recipe-verifier", () => {
    it("passes a complete run; trusts only at successCount >= 2", () => {
        const fresh = verifyRecipeRun({ outcome: COMPLETE, recipe: makeRecipe({ successCount: 1 }) });
        expect(fresh.pass).toBe(true);
        expect(fresh.trustedForLocalUse).toBe(false);
        const trusted = verifyRecipeRun({ outcome: COMPLETE, recipe: makeRecipe({ successCount: 2 }) });
        expect(trusted.trustedForLocalUse).toBe(true);
    });
    it("treats a clean final-submit gate as a passing fill", () => {
        const v = verifyRecipeRun({ outcome: BLOCKED_FINAL, recipe: makeRecipe() });
        expect(v.pass).toBe(true);
    });
    it("fails when an unresolved (non-final-submit) blocker is present", () => {
        const v = verifyRecipeRun({ outcome: BLOCKED_WIDGET, recipe: makeRecipe() });
        expect(v.pass).toBe(false);
        expect(v.unresolvedBlocker?.errorCode).toBe("VALUE_NOT_COMMITTED");
    });
});
// ---------------------------------------------------------------------------
// workspace + discovery artifacts + redaction
// ---------------------------------------------------------------------------
describe("workspace", () => {
    let runDir;
    let ws;
    beforeEach(async () => {
        runDir = await mkdtemp(join(tmpdir(), "hanziws-"));
        ws = new Workspace(runDir);
        await ws.init();
    });
    afterEach(async () => { await rm(runDir, { recursive: true, force: true }); });
    it("selectionLogPath is inside the per-run workspace, not global .local-agent", () => {
        expect(ws.selectionLogPath).toContain(join("workspace", "selection-log.jsonl"));
        expect(ws.selectionLogPath.startsWith(runDir)).toBe(true);
        expect(ws.selectionLogPath).not.toContain(".local-agent");
    });
    it("redacts secrets in payloads.jsonl", async () => {
        await ws.appendPayload({ type: "llm_request", token: "SECRET-TOKEN", authorization: "Bearer xyz", note: "ok" });
        const content = await readFile(join(ws.dir, "payloads.jsonl"), "utf8");
        expect(content).not.toContain("SECRET-TOKEN");
        expect(content).not.toContain("Bearer xyz");
        expect(content).toContain("ok");
    });
    it("mirrors issues into events.jsonl", async () => {
        await ws.appendIssue({ type: "discovery_failed", reason: "x" });
        const issues = await readFile(join(ws.dir, "issues.jsonl"), "utf8");
        const events = await readFile(join(ws.dir, "events.jsonl"), "utf8");
        expect(issues).toContain("discovery_failed");
        expect(events).toContain("discovery_failed");
    });
    it("writes live.json with mode/phase", async () => {
        await ws.updateLive({ mode: "auto", phase: "recipe", step: 3, recipeId: "r1" });
        const live = JSON.parse(await readFile(join(ws.dir, "live.json"), "utf8"));
        expect(live.mode).toBe("auto");
        expect(live.phase).toBe("recipe");
    });
});
describe("discovery-runner", () => {
    let runDir;
    let ws;
    beforeEach(async () => {
        runDir = await mkdtemp(join(tmpdir(), "hanzidisc-"));
        ws = new Workspace(runDir);
        await ws.init();
    });
    afterEach(async () => { await rm(runDir, { recursive: true, force: true }); });
    const evidence = {
        task: "apply", profileSchema: ["firstName"], platformGuess: "workday",
        url: "https://x.wd5.myworkdayjobs.com/job/123", visibleFields: [{ label: "First Name", type: "text", required: true }],
        visibleButtons: ["Save and Continue"], safetyPolicy: "policy",
    };
    const fakeBrain = {
        async discover() {
            return {
                recipe: makeRecipe({ successCount: 0 }),
                confidence: 0.9,
                fieldIntents: [{ label: "First Name", intent: "firstName", widgetType: "text" }],
            };
        },
        async repair() { throw new Error("not used"); },
    };
    it("writes workspace artifacts and saves recipe only when verified", async () => {
        const payloads = [];
        const discover = makeDiscoveryRunner({
            brain: fakeBrain,
            gatherEvidence: async () => evidence,
            replayRecipe: async () => ({ ok: true, outcome: COMPLETE, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: false } }),
            workspace: ws,
            onPayload: (e) => { payloads.push(e); void ws.appendPayload(e); },
        });
        const result = await discover();
        expect(result.ok).toBe(true);
        const files = await readdir(ws.dir);
        expect(files).toContain("generated-recipe.json");
        expect(files).toContain("plan.md");
        expect(files).toContain("verification.json");
        expect(files).toContain("payloads.jsonl");
        // verification.json says pass
        const verification = JSON.parse(await readFile(join(ws.dir, "verification.json"), "utf8"));
        expect(verification.pass).toBe(true);
        // payloads were logged (generated recipe + verification events)
        expect(payloads.some((p) => p.type === "discovery_recipe_generated")).toBe(true);
        expect(payloads.some((p) => p.type === "discovery_verification")).toBe(true);
    });
    it("does NOT save and returns a blocker when verification fails", async () => {
        const discover = makeDiscoveryRunner({
            brain: fakeBrain,
            gatherEvidence: async () => evidence,
            replayRecipe: async () => ({ ok: false, outcome: BLOCKED_WIDGET, failure: { fieldLabel: "School", blocker: BLOCKED_WIDGET.blocker }, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: ["School"], advancedAfterPrimaryAction: false } }),
            workspace: ws,
        });
        const result = await discover();
        expect(result.ok).toBe(false);
        expect(result.verification?.pass).toBe(false);
    });
    it("blocks on low confidence without running", async () => {
        let ran = false;
        const lowConf = {
            async discover() { return { recipe: makeRecipe(), confidence: 0.1 }; },
            async repair() { throw new Error("nope"); },
        };
        const discover = makeDiscoveryRunner({
            brain: lowConf,
            gatherEvidence: async () => evidence,
            replayRecipe: async () => { ran = true; return { ok: true, outcome: COMPLETE, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: false } }; },
            workspace: ws,
        });
        const result = await discover();
        expect(result.ok).toBe(false);
        expect(result.blocker?.errorCode).toBe("DISCOVERY_FAILED");
        expect(ran).toBe(false);
    });
});
// ---------------------------------------------------------------------------
// NO_NETWORK_CANDIDATES surfaces explicitly (not silent)
// ---------------------------------------------------------------------------
describe("widget-resolver — NO_NETWORK_CANDIDATES is explicit", () => {
    let tmp;
    beforeEach(async () => { tmp = await mkdtemp(join(tmpdir(), "hanzinn-")); });
    afterEach(async () => { await rm(tmp, { recursive: true, force: true }); });
    /** Minimal fake Playwright Page that captures no network responses. */
    function makeFakePage() {
        const locator = () => ({
            first: () => ({
                isVisible: async () => true,
                click: async () => { },
                count: async () => 0,
                fill: async () => { },
                textContent: async () => "",
            }),
            count: async () => 0,
            filter: () => locator(),
        });
        return {
            locator,
            getByRole: () => locator(),
            keyboard: { type: async () => { }, press: async () => { } },
            waitForTimeout: async () => { },
            on: () => { },
            off: () => { },
        };
    }
    it("returns NO_NETWORK_CANDIDATES explicitly (does not silently succeed)", async () => {
        const page = makeFakePage();
        const schemaStore = new WidgetSchemaStore(join(tmp, "schemas.json"));
        const result = await resolveViaClickCatchLearn({
            page,
            fieldLocator: page.locator().first(),
            targetValue: "Stanford University",
            platform: "workday",
            fieldLabel: "School",
            intent: "school",
            schemaStore,
            networkWaitMs: 40,
            networkSettleMs: 5,
        });
        expect(result.ok).toBe(false);
        expect(result.errorCode).toBe("NO_NETWORK_CANDIDATES");
        expect(result.suggestedNextAction).toBeTruthy();
    });
});
