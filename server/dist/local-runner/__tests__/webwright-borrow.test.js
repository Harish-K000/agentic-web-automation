/**
 * Tests for the Webwright-borrowed local-runner additions:
 *   - model routing (router + finalVision roles, Qwen defaults, env precedence)
 *   - recipe-tool catalog (compact tools, cost classes, router context = no DOM)
 *   - final-run artifacts + critical-point screenshot gating
 *   - critical-point verifier (DOM-first, vision only when ambiguous)
 *   - workspace sandbox (path + secret guards)
 *   - explore runner (sandboxed scratch, recipe synthesis, save-only-if-verified,
 *     never executes generated code as the trusted runtime)
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, readdir, stat } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { resolveModelForRole, resolveRouting, supportsVisionForModel } from "../model-router.js";
import { buildRecipeToolCatalog, trustedTools, pickToolForPage, buildRouterContext, classifyCostClass, deriveToolName, } from "../recipe-tool-catalog.js";
import { Workspace } from "../workspace.js";
import { CRITICAL_POINTS, nextFinalRunId } from "../final-run.js";
import { verifyCriticalPoints } from "../critical-point-verifier.js";
import { isPathInsideWorkspace, scanScratchForViolations, isScratchSafe } from "../workspace-sandbox.js";
import { makeExploreRunner } from "../explore-runner.js";
import { parseMode, ALL_MODES } from "../recipe-types.js";
import { RecipeStore } from "../../browser-agent/recipes/store.js";
// ---------------------------------------------------------------------------
// model routing
// ---------------------------------------------------------------------------
describe("model-router roles", () => {
    it("defaults text roles to Qwen3 Next and vision roles to Qwen3 VL", () => {
        const e = {};
        expect(resolveModelForRole("developerBrain", undefined, e)).toBe("qwen.qwen3-next-80b-a3b");
        expect(resolveModelForRole("router", undefined, e)).toBe("qwen.qwen3-next-80b-a3b");
        expect(resolveModelForRole("discovery", undefined, e)).toBe("qwen.qwen3-next-80b-a3b");
        expect(resolveModelForRole("navigator", undefined, e)).toBe("qwen.qwen3-next-80b-a3b");
        expect(resolveModelForRole("somVision", undefined, e)).toBe("qwen.qwen3-vl-235b-a22b");
        expect(resolveModelForRole("finalVision", undefined, e)).toBe("qwen.qwen3-vl-235b-a22b");
        expect(resolveModelForRole("navigatorVision", undefined, e)).toBe("qwen.qwen3-vl-235b-a22b");
    });
    it("supportsVisionForModel: VL true, coder false", () => {
        expect(supportsVisionForModel("qwen.qwen3-vl-235b-a22b")).toBe(true);
        expect(supportsVisionForModel("qwen.qwen3-coder-next")).toBe(false);
    });
    it("a text-only --model does NOT force text model onto vision roles", () => {
        const e = {};
        expect(resolveModelForRole("somVision", "qwen.qwen3-coder-next", e)).toBe("qwen.qwen3-vl-235b-a22b");
        expect(resolveModelForRole("finalVision", "qwen.qwen3-coder-next", e)).toBe("qwen.qwen3-vl-235b-a22b");
    });
    it("a vision-capable --model IS used for vision roles", () => {
        expect(resolveModelForRole("somVision", "qwen.qwen3-vl-235b-a22b", {})).toBe("qwen.qwen3-vl-235b-a22b");
    });
    it("role-specific env overrides LOCAL_RUNNER_TEXT_MODEL and --model", () => {
        const e = { LOCAL_RUNNER_DISCOVERY_MODEL: "role-x", LOCAL_RUNNER_TEXT_MODEL: "text-y" };
        expect(resolveModelForRole("discovery", "cli-z", e)).toBe("role-x");
        // developerBrain has no role env → falls to TEXT model
        expect(resolveModelForRole("developerBrain", "cli-z", e)).toBe("text-y");
    });
    it("LOCAL_RUNNER_SOM_VISION_MODEL / FINAL_VISION_MODEL override defaults", () => {
        expect(resolveModelForRole("somVision", undefined, { LOCAL_RUNNER_SOM_VISION_MODEL: "vis-a" })).toBe("vis-a");
        expect(resolveModelForRole("finalVision", undefined, { LOCAL_RUNNER_FINAL_VISION_MODEL: "vis-b" })).toBe("vis-b");
    });
    it("router env override works", () => {
        expect(resolveModelForRole("router", "cli", { LOCAL_RUNNER_ROUTER_MODEL: "router-m" })).toBe("router-m");
    });
    it("resolveRouting includes all roles", () => {
        const r = resolveRouting(undefined, {});
        expect(r.routerModel).toBeTruthy();
        expect(r.finalVisionModel).toBe("qwen.qwen3-vl-235b-a22b");
        expect(r.somTextModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.navigatorModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.navigatorVisionModel).toBe("qwen.qwen3-vl-235b-a22b");
    });
});
// ---------------------------------------------------------------------------
// recipe-tool catalog
// ---------------------------------------------------------------------------
describe("recipe-tool catalog", () => {
    let dir;
    let store;
    beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "hanzicat-")); store = new RecipeStore(dir); });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
    const contactActions = [
        { type: "FillField", fieldIntent: "firstName" },
        { type: "FillField", fieldIntent: "lastName" },
        { type: "ClickPrimaryAction" },
    ];
    it("verified recipes appear as zero_llm_replay tools", () => {
        store.saveVerifiedRecipe("workday", "application", "fpA", contactActions, { confidence: 0.9, model: "m" });
        const catalog = buildRecipeToolCatalog(store);
        expect(catalog.length).toBe(1);
        const t = catalog[0];
        expect(t.costClass).toBe("zero_llm_replay");
        expect(t.trusted).toBe(true);
        expect(t.supportedFieldIntents).toContain("firstName");
        expect(t.requiredProfileFields).toContain("lastName");
        expect(t.expectedSuccessSignals).toContain("page_advanced");
        expect(trustedTools(catalog).length).toBe(1);
    });
    it("classifies cost classes: cheap_router (untrusted) and repair_needed (failures dominate)", () => {
        store.saveRecipe("greenhouse", "application", "fpB", contactActions); // successCount 1, untrusted
        store.saveRecipe("lever", "application", "fpC", contactActions);
        store.recordFailure("lever", "application", "fpC");
        store.recordFailure("lever", "application", "fpC"); // fail 2 > success 1
        const byFp = new Map(buildRecipeToolCatalog(store).map((t) => [t.stepFingerprint, t]));
        expect(byFp.get("fpB").costClass).toBe("cheap_router");
        expect(byFp.get("fpC").costClass).toBe("repair_needed");
    });
    it("pickToolForPage matches platform+flow+fingerprint", () => {
        store.saveVerifiedRecipe("workday", "application", "fpA", contactActions, {});
        const catalog = buildRecipeToolCatalog(store);
        expect(pickToolForPage(catalog, { platform: "workday", flow: "application", stepFingerprint: "fpA" })).toBeTruthy();
        expect(pickToolForPage(catalog, { platform: "workday", flow: "application", stepFingerprint: "nope" })).toBeUndefined();
    });
    it("router context contains ONLY the catalog + compact page summary (no DOM)", () => {
        store.saveVerifiedRecipe("workday", "application", "fpA", contactActions, {});
        const catalog = buildRecipeToolCatalog(store);
        const ctx = buildRouterContext(catalog, {
            url: "https://x.wd5.myworkdayjobs.com/job/1", platform: "workday", flow: "application",
            stepFingerprint: "fpA", requiredMissing: 2, fieldIntents: ["firstName", "lastName"], visibleButtons: ["Save and Continue"],
        });
        const json = JSON.stringify(ctx);
        expect(ctx.tools.length).toBe(1);
        expect(ctx.page.platform).toBe("workday");
        // No raw DOM / html leaked into the router context.
        expect(json).not.toContain("rawDom");
        expect(json).not.toMatch(/<html|<div|outerHTML/i);
    });
    it("deriveToolName is deterministic and readable", () => {
        const r = { id: "x", platform: "workday", flow: "application", stepFingerprint: "abcdef12", actions: contactActions, successCount: 2, failCount: 0, lastUsed: 0 };
        expect(deriveToolName(r)).toBe("apply_workday_contact_abcd");
        expect(classifyCostClass(r)).toBe("zero_llm_replay");
    });
});
// ---------------------------------------------------------------------------
// final-run artifacts + critical screenshots
// ---------------------------------------------------------------------------
describe("final-run artifacts", () => {
    let runDir;
    let ws;
    beforeEach(async () => { runDir = await mkdtemp(join(tmpdir(), "hanzifr-")); ws = new Workspace(runDir); await ws.init(); });
    afterEach(async () => { await rm(runDir, { recursive: true, force: true }); });
    it("startFinalRun creates final_runs/run_001 with the artifact files", async () => {
        const fr = await ws.startFinalRun();
        expect(fr.dir).toContain(join("final_runs", "run_001"));
        await fr.appendExecutionLog({ step: 1, action: "FillField" });
        await fr.writeFinalVerification({ pass: true });
        const files = await readdir(fr.dir);
        expect(files).toContain("recipe_execution_log.jsonl");
        expect(files).toContain("critical_points.json");
        expect(files).toContain("final_verification.json");
        expect(files).toContain("screenshots");
    });
    it("captures a screenshot ONLY for recognized critical points", async () => {
        const fr = await ws.startFinalRun();
        const b64 = Buffer.from("img").toString("base64");
        expect(await fr.saveCriticalScreenshot("first_page_loaded", b64)).toBe(true);
        expect(await fr.saveCriticalScreenshot("file_upload_completed", b64)).toBe(true);
        // a normal per-field moment is NOT critical → skipped, no screenshot
        expect(await fr.saveCriticalScreenshot("filled_first_name", b64)).toBe(false);
        const shots = await readdir(fr.screenshotsDir);
        expect(shots.length).toBe(2);
        const cp = JSON.parse(await readFile(join(fr.dir, "critical_points.json"), "utf8"));
        expect(cp.map((c) => c.point)).toEqual(["first_page_loaded", "file_upload_completed"]);
    });
    it("CRITICAL_POINTS contains the documented milestones", () => {
        for (const p of ["first_page_loaded", "file_upload_completed", "email_verification_completed", "page_transition_completed", "final_pre_submit_review", "failure_or_repair"]) {
            expect(CRITICAL_POINTS).toContain(p);
        }
    });
    it("execution log redacts secrets", async () => {
        const fr = await ws.startFinalRun();
        await fr.appendExecutionLog({ step: 1, token: "SECRET-TOKEN", note: "ok" });
        const content = await readFile(join(fr.dir, "recipe_execution_log.jsonl"), "utf8");
        expect(content).not.toContain("SECRET-TOKEN");
        expect(content).toContain("ok");
    });
    it("nextFinalRunId increments", async () => {
        const finalRuns = join(ws.dir, "final_runs");
        await ws.startFinalRun(); // run_001
        expect(await nextFinalRunId(finalRuns)).toBe("run_002");
    });
});
// ---------------------------------------------------------------------------
// critical-point verifier
// ---------------------------------------------------------------------------
describe("critical-point verifier", () => {
    const base = {
        finalLayer: { requiredMissing: 0, hasValidationErrors: false },
        hadUpload: false, emailRequired: false,
        finalSubmitClicked: false, allowFinalSubmit: false,
        hadPrimaryAction: true, advancedAfterPrimaryAction: true,
    };
    it("passes when all DOM evidence is good", () => {
        const r = verifyCriticalPoints(base);
        expect(r.pass).toBe(true);
        expect(r.needsVisionVerification).toBe(false);
    });
    it("fails when required fields remain and no blocker", () => {
        const r = verifyCriticalPoints({ ...base, finalLayer: { requiredMissing: 2, hasValidationErrors: false } });
        expect(r.pass).toBe(false);
    });
    it("flags vision verification only when validation state is unknown (no model call here)", () => {
        const r = verifyCriticalPoints({ ...base, finalLayer: { requiredMissing: 0 } });
        expect(r.needsVisionVerification).toBe(true);
        expect(r.pass).toBe(false);
        expect(r.ambiguousReasons).toContain("validation_errors_unknown");
    });
    it("final submit gate fails when clicked without permission", () => {
        const r = verifyCriticalPoints({ ...base, finalSubmitClicked: true, allowFinalSubmit: false });
        expect(r.checks.find((c) => c.name === "final_submit_gate")?.pass).toBe(false);
        expect(r.pass).toBe(false);
    });
    it("upload + email checks only when relevant", () => {
        const ok = verifyCriticalPoints({ ...base, hadUpload: true, resumePathExists: true, uploadSucceeded: true, emailRequired: true, emailSucceeded: true });
        expect(ok.pass).toBe(true);
        const bad = verifyCriticalPoints({ ...base, hadUpload: true, resumePathExists: true, uploadSucceeded: false });
        expect(bad.pass).toBe(false);
    });
});
// ---------------------------------------------------------------------------
// workspace sandbox
// ---------------------------------------------------------------------------
describe("workspace sandbox", () => {
    const wd = "/tmp/run/workspace";
    it("accepts paths inside the workspace, rejects escapes", () => {
        expect(isPathInsideWorkspace(wd, "/tmp/run/workspace/scratch/a.txt")).toBe(true);
        expect(isPathInsideWorkspace(wd, "scratch/a.txt")).toBe(true);
        expect(isPathInsideWorkspace(wd, "/tmp/run/workspace/../escape.txt")).toBe(false);
        expect(isPathInsideWorkspace(wd, "/etc/passwd")).toBe(false);
    });
    it("flags secret access and fs escapes in scratch", () => {
        expect(scanScratchForViolations("const k = process.env.AWS_SECRET_ACCESS_KEY").length).toBeGreaterThan(0);
        expect(scanScratchForViolations("document.cookie").length).toBeGreaterThan(0);
        expect(scanScratchForViolations("require('child_process')").length).toBeGreaterThan(0);
        expect(scanScratchForViolations("open('../../etc/passwd')").length).toBeGreaterThan(0);
        expect(isScratchSafe("const selector = '#apply-button'")).toBe(true);
    });
});
describe("workspace scratch writer", () => {
    let runDir;
    let ws;
    beforeEach(async () => { runDir = await mkdtemp(join(tmpdir(), "hanziscratch-")); ws = new Workspace(runDir); await ws.init(); });
    afterEach(async () => { await rm(runDir, { recursive: true, force: true }); });
    it("writes scratch files under workspace/scratch", async () => {
        await ws.writeScratch(join("scratch", "selectors.txt"), "#apply-button");
        const content = await readFile(join(ws.dir, "scratch", "selectors.txt"), "utf8");
        expect(content).toBe("#apply-button");
    });
    it("refuses to write outside the workspace (path escape)", async () => {
        await ws.writeScratch(join("..", "escape.txt"), "nope");
        await expect(stat(join(ws.dir, "..", "escape.txt"))).rejects.toBeTruthy();
    });
});
// ---------------------------------------------------------------------------
// explore mode + runner
// ---------------------------------------------------------------------------
describe("explore mode", () => {
    it("parseMode accepts explore", () => {
        expect(parseMode("explore")).toBe("explore");
        expect(ALL_MODES).toContain("explore");
    });
});
describe("explore runner", () => {
    let dir;
    let store;
    beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "hanziexp-")); store = new RecipeStore(dir); });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
    const evidence = {
        task: "apply", profileSchema: ["firstName"], platformGuess: "workday",
        url: "https://x.wd5.myworkdayjobs.com/job/1",
        visibleFields: [{ label: "First Name", type: "text", required: true }],
        visibleButtons: ["Save and Continue"], safetyPolicy: "policy",
    };
    const recipe = {
        id: "workday:application:fpE", platform: "workday", flow: "application", stepFingerprint: "fpE",
        actions: [{ type: "FillField", fieldIntent: "firstName" }], successCount: 0, failCount: 0, lastUsed: Date.now(),
    };
    const goodReplay = { ok: true, outcome: { status: "complete", answer: "", steps: 1 }, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: true } };
    it("synthesizes a recipe, replays deterministically, and saves only if verified", async () => {
        let replayCalls = 0;
        const explore = makeExploreRunner({
            gatherEvidence: async () => evidence,
            brain: { async discover() { return { recipe, confidence: 0.9 }; }, async repair() { throw new Error("no"); } },
            replayRecipe: async (r) => { replayCalls++; expect(r).toBe(recipe); return goodReplay; },
            recipeStore: store,
            workspaceDir: dir,
        });
        const res = await explore();
        expect(res.ok).toBe(true);
        expect(replayCalls).toBe(1);
        // saved + trusted so future runs reuse it
        expect(store.getVerifiedRecipe("workday", "application", "fpE")).not.toBeNull();
    });
    it("writes safe scratch inside the workspace and BLOCKS unsafe scratch (never executed)", async () => {
        const written = [];
        const issues = [];
        const explore = makeExploreRunner({
            gatherEvidence: async () => evidence,
            probe: async () => [
                { name: "selectors.txt", content: "#apply-button, [data-automation-id=firstName]" }, // safe
                { name: "leak.js", content: "const k = process.env.AWS_SECRET_ACCESS_KEY" }, // blocked
            ],
            writeScratch: async (rel) => { written.push(rel); },
            brain: { async discover() { return { recipe, confidence: 0.9 }; }, async repair() { throw new Error("no"); } },
            replayRecipe: async () => goodReplay,
            recipeStore: store,
            workspaceDir: dir,
            onIssue: (e) => issues.push(e),
        });
        const res = await explore();
        expect(res.ok).toBe(true);
        expect(written).toEqual([join("scratch", "selectors.txt")]); // only the safe one
        expect(issues.some((i) => i.type === "explore_scratch_blocked" && i.reason === "sandbox_violation")).toBe(true);
    });
    it("returns a blocker (no save, no replay) on low discovery confidence", async () => {
        let replayCalls = 0;
        const explore = makeExploreRunner({
            gatherEvidence: async () => evidence,
            brain: { async discover() { return { recipe, confidence: 0.1 }; }, async repair() { throw new Error("no"); } },
            replayRecipe: async () => { replayCalls++; return goodReplay; },
            recipeStore: store,
            workspaceDir: dir,
        });
        const res = await explore();
        expect(res.ok).toBe(false);
        expect(res.blocker?.errorCode).toBe("DISCOVERY_FAILED");
        expect(replayCalls).toBe(0);
        expect(store.getVerifiedRecipe("workday", "application", "fpE")).toBeNull();
    });
    it("does NOT save when verification fails", async () => {
        const explore = makeExploreRunner({
            gatherEvidence: async () => evidence,
            brain: { async discover() { return { recipe, confidence: 0.9 }; }, async repair() { throw new Error("no"); } },
            replayRecipe: async () => ({ ok: false, outcome: { status: "blocked", answer: "", steps: 1, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "x" } }, metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: ["First Name"], advancedAfterPrimaryAction: false } }),
            recipeStore: store,
            workspaceDir: dir,
        });
        const res = await explore();
        expect(res.ok).toBe(false);
        expect(store.getVerifiedRecipe("workday", "application", "fpE")).toBeNull();
    });
});
