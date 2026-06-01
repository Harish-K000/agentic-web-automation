/**
 * Tests for the recipe-runner correctness gaps:
 *   - required missing field is a structured failure (not silent skip-to-complete)
 *   - optional action can be skipped without failure
 *   - replay does not return complete when final snapshot has requiredMissing > 0
 *   - verifier refuses to trust a replay that skipped a required action
 *   - UploadFile resolves the profile path and calls the upload seam
 *   - SelectOptionPath preserves + passes optionPath
 *   - unsupported action types cannot be silently completed (parser rejects)
 *   - workspace read helpers feed repair evidence (recent issues + selections)
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { executeRecipe } from "../recipe-executor.js";
import { verifyRecipeRun } from "../recipe-verifier.js";
import { buildRepairUserMessage, parseDiscoveryResponse } from "../discovery-prompts.js";
import { Workspace } from "../workspace.js";
// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function field(over = {}) {
    return { ref: "[data-hanzi-id=1]", label: "First Name", type: "text", required: true, value: "", selected: [], disabled: false, ...over };
}
function layer(fields, over = {}) {
    const requiredMissing = fields.filter((f) => f.required && !f.value).length;
    return {
        url: "https://x.wd5.myworkdayjobs.com/job/1", title: "Apply", fingerprint: "fp", platform: "workday",
        hasOverlay: false, fields, buttons: [], requiredMissing, requiredFilled: 0, ...over,
    };
}
function recipe(over = {}) {
    return {
        id: "workday:application:fp1", platform: "workday", flow: "application", stepFingerprint: "fp1",
        actions: [{ type: "FillField", fieldIntent: "firstName" }],
        successCount: 1, failCount: 0, lastUsed: Date.now(), ...over,
    };
}
const noopTool = async () => ({ success: true, output: {} });
// ---------------------------------------------------------------------------
// Missing required field → structured failure
// ---------------------------------------------------------------------------
describe("recipe-executor missing-field handling", () => {
    it("fails when a required recipe field is missing and optional is not set", async () => {
        const ctx = {
            executeTool: noopTool,
            // snapshot has NO firstName field — the recipe wants it
            snapshot: async () => layer([field({ label: "Email", type: "text" })]),
            profile: { firstName: "Jane" },
            allowFinalSubmit: false,
            execField: async () => { throw new Error("should not fill — field absent"); },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "FillField", fieldIntent: "firstName" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("USER_INPUT_REQUIRED");
        expect(res.failure?.fieldIntent).toBe("firstName");
    });
    it("skips an OPTIONAL action whose field is missing, without failing", async () => {
        let calls = 0;
        let snap = 0;
        const ctx = {
            executeTool: noopTool,
            // firstName starts empty, becomes filled after the fill action.
            snapshot: async () => { snap++; return layer([field({ label: "First Name", value: snap > 1 ? "Jane" : "" })]); },
            profile: { firstName: "Jane" },
            allowFinalSubmit: false,
            execField: async () => { calls++; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({
            actions: [
                { type: "FillField", fieldIntent: "firstName" },
                { type: "FillField", fieldIntent: "linkedin", optional: true }, // absent + optional
            ],
        }), ctx);
        expect(res.ok).toBe(true);
        expect(calls).toBe(1); // only firstName filled; optional linkedin skipped
    });
    it("does NOT return complete when the final snapshot still has required fields missing", async () => {
        // firstName present (filled), but a SECOND required field (Email) is present
        // and unfilled and was never an action → final snapshot requiredMissing > 0.
        let snap = 0;
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => {
                snap++;
                // After firstName is filled, the page still shows a required, empty Email.
                return layer([
                    field({ label: "First Name", value: snap > 1 ? "Jane" : "" }),
                    field({ label: "Email", type: "text", value: "" }),
                ]);
            },
            profile: { firstName: "Jane" }, // no email in profile
            allowFinalSubmit: false,
            execField: async () => ({ ok: true }),
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "FillField", fieldIntent: "firstName" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.metrics?.requiredMissingAfterReplay).toContain("Email");
    });
    it("returns complete + advanced when a primary action advances the page", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([], { submitButton: { ref: "[r]", label: "Save and Continue" } }),
            profile: {},
            allowFinalSubmit: false,
            clickPrimary: async () => ({ ok: true, advanced: true }),
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(res.metrics?.advancedAfterPrimaryAction).toBe(true);
    });
});
// ---------------------------------------------------------------------------
// Verifier refuses to trust a skip-to-complete
// ---------------------------------------------------------------------------
describe("recipe-verifier with replay metrics", () => {
    it("does not trust a run that skipped a required action", () => {
        const v = verifyRecipeRun({
            outcome: { status: "complete", answer: "", steps: 2 },
            recipe: recipe(),
            metrics: { skippedRequiredActions: ["Phone"], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: false },
        });
        expect(v.pass).toBe(false);
        expect(v.checks.find((c) => c.name === "no_skipped_required_actions")?.pass).toBe(false);
    });
    it("does not pass when final snapshot still has required fields missing", () => {
        const v = verifyRecipeRun({
            outcome: { status: "complete", answer: "", steps: 2 },
            recipe: recipe(),
            metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: ["Email"], advancedAfterPrimaryAction: false },
        });
        expect(v.pass).toBe(false);
        expect(v.finalSnapshotRequiredMissing).toBe(1);
    });
    it("a final-submit gate must FAIL when metrics explicitly report missing required fields", () => {
        const v = verifyRecipeRun({
            outcome: { status: "blocked", answer: "", steps: 3, blocker: { errorCode: "FINAL_SUBMIT_CONFIRMATION_REQUIRED", message: "approve?" } },
            recipe: recipe(),
            metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: ["Signature"], advancedAfterPrimaryAction: false },
        });
        expect(v.pass).toBe(false);
        expect(v.checks.find((c) => c.name === "final_snapshot_no_required_missing")?.pass).toBe(false);
    });
    it("a final-submit gate passes when no required fields are missing", () => {
        const v = verifyRecipeRun({
            outcome: { status: "blocked", answer: "", steps: 3, blocker: { errorCode: "FINAL_SUBMIT_CONFIRMATION_REQUIRED", message: "approve?" } },
            recipe: recipe(),
            metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: false },
        });
        expect(v.pass).toBe(true);
    });
    it("passes a clean complete with no skips and no missing", () => {
        const v = verifyRecipeRun({
            outcome: { status: "complete", answer: "", steps: 2 },
            recipe: recipe({ successCount: 1 }),
            metrics: { skippedRequiredActions: [], requiredMissingAfterReplay: [], advancedAfterPrimaryAction: true },
        });
        expect(v.pass).toBe(true);
    });
});
// ---------------------------------------------------------------------------
// UploadFile
// ---------------------------------------------------------------------------
describe("recipe-executor UploadFile", () => {
    it("resolves the resume path from the profile and calls the upload seam", async () => {
        let uploadedPath = "";
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file", required: false })]),
            profile: { resume: "C:/cv/jane-resume.pdf" },
            allowFinalSubmit: false,
            uploadFile: async (path) => { uploadedPath = path; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "resume" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(uploadedPath).toBe("C:/cv/jane-resume.pdf");
    });
    it("fails (USER_INPUT_REQUIRED) when no resume path is in the profile and not optional", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file" })]),
            profile: {},
            allowFinalSubmit: false,
            uploadFile: async () => { throw new Error("should not upload"); },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "resume" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("USER_INPUT_REQUIRED");
        // message names the exact expected profile keys
        expect(res.failure?.blocker.message).toContain("profile.files.resume");
        expect(res.failure?.blocker.message).toContain("profile.resume");
    });
    it("resolves profile.files.resume when the recipe intent is 'files.resume'", async () => {
        let uploadedPath = "";
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file", required: false })]),
            profile: { files: { resume: "C:/cv/resume.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async (path) => { uploadedPath = path; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "files.resume" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(uploadedPath).toBe("C:/cv/resume.pdf");
    });
    it("resolves profile.files.coverLetter when the recipe intent is 'files.coverLetter'", async () => {
        let uploadedPath = "";
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Cover Letter", type: "file", required: false })]),
            profile: { files: { coverLetter: "C:/cv/cover.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async (path) => { uploadedPath = path; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "files.coverLetter" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(uploadedPath).toBe("C:/cv/cover.pdf");
    });
    it("IGNORES a stale recipe filePath when fieldIntent is 'resume' (uses profile.files.resume)", async () => {
        let uploadedPath = "";
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file", required: false })]),
            profile: { files: { resume: "C:/profile/correct-resume.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async (path) => { uploadedPath = path; return { ok: true }; },
        };
        // Old saved recipe carries a stale literal filePath alongside the intent.
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "resume", filePath: "C:/wrong/stale.pdf" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(uploadedPath).toBe("C:/profile/correct-resume.pdf");
        expect(uploadedPath).not.toBe("C:/wrong/stale.pdf");
    });
    it("IGNORES a stale recipe filePath when fieldIntent is 'files.resume'", async () => {
        let uploadedPath = "";
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file", required: false })]),
            profile: { files: { resume: "C:/profile/correct-resume.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async (path) => { uploadedPath = path; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "files.resume", filePath: "C:/wrong/stale.pdf" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(uploadedPath).toBe("C:/profile/correct-resume.pdf");
    });
    it("IGNORES a stale recipe filePath when fieldIntent is 'coverLetter' (uses profile.files.coverLetter)", async () => {
        let uploadedPath = "";
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Cover Letter", type: "file", required: false })]),
            profile: { files: { coverLetter: "C:/profile/correct-cover.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async (path) => { uploadedPath = path; return { ok: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "coverLetter", filePath: "C:/wrong/stale-cover.pdf" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(uploadedPath).toBe("C:/profile/correct-cover.pdf");
    });
    it("STILL fails when fieldIntent is set, no profile path exists, and a stale filePath is present", async () => {
        // The stale filePath must NOT rescue a profile-bound upload with no profile value.
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file" })]),
            profile: {},
            allowFinalSubmit: false,
            uploadFile: async () => { throw new Error("should not upload a stale path"); },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "resume", filePath: "C:/wrong/stale.pdf" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("USER_INPUT_REQUIRED");
    });
    it("missing cover letter names profile.files.coverLetter or profile.coverLetter", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Cover Letter", type: "file" })]),
            profile: {},
            allowFinalSubmit: false,
            uploadFile: async () => { throw new Error("should not upload"); },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "files.coverLetter" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.message).toContain("profile.files.coverLetter");
        expect(res.failure?.blocker.message).toContain("profile.coverLetter");
    });
});
// ---------------------------------------------------------------------------
// SelectOptionPath
// ---------------------------------------------------------------------------
describe("recipe-executor SelectOptionPath", () => {
    it("passes the optionPath through to the select-path seam", async () => {
        let received = [];
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Job Category", type: "workday_prompt", required: false })]),
            profile: { other: "Engineering" }, // resolves value for the field
            allowFinalSubmit: false,
            selectPath: async (path) => { received = path; return { ok: true }; },
        };
        const r = recipe({
            actions: [{ type: "SelectOptionPath", fieldIntent: "other", value: "x", optionPath: ["Engineering", "Software", "Backend"] }],
        });
        const res = await executeRecipe(r, ctx);
        expect(res.ok).toBe(true);
        expect(received).toEqual(["Engineering", "Software", "Backend"]);
    });
});
// ---------------------------------------------------------------------------
// Parser: preservation + rejection of unsupported types
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// SoM repair wiring in the executor (upload + missing required field)
// ---------------------------------------------------------------------------
describe("recipe-executor SoM repair wiring", () => {
    it("UploadFile VALUE_NOT_COMMITTED triggers somRepair once and proceeds on success", async () => {
        const somCalls = [];
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file", required: false })]),
            profile: { files: { resume: "C:/cv/resume.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async () => ({ ok: false, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "covered" } }),
            somRepair: async ({ actionKey }) => { somCalls.push(actionKey); return { ok: true, changed: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "resume" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(somCalls).toEqual(["upload:resume:VALUE_NOT_COMMITTED"]);
    });
    it("UploadFile returns the original failure when somRepair fails", async () => {
        let calls = 0;
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file", required: false })]),
            profile: { files: { resume: "C:/cv/resume.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async () => ({ ok: false, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "covered" } }),
            somRepair: async () => { calls++; return { ok: false, changed: false }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "resume" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("VALUE_NOT_COMMITTED");
        expect(calls).toBe(1); // attempted exactly once
    });
    it("missing required field triggers somRepair once and proceeds on success", async () => {
        const somCalls = [];
        const ctx = {
            executeTool: noopTool,
            // firstName is NOT present on the page
            snapshot: async () => layer([field({ label: "Email", type: "text", required: false })]),
            profile: { firstName: "Jane" },
            allowFinalSubmit: false,
            somRepair: async ({ actionKey }) => { somCalls.push(actionKey); return { ok: true, changed: true }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "FillField", fieldIntent: "firstName" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(somCalls).toEqual(["missing-field:firstName:USER_INPUT_REQUIRED"]);
    });
    it("missing required field returns the original structured failure when somRepair fails", async () => {
        let calls = 0;
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Email", type: "text", required: false })]),
            profile: { firstName: "Jane" },
            allowFinalSubmit: false,
            somRepair: async () => { calls++; return { ok: false, changed: false }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "FillField", fieldIntent: "firstName" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("USER_INPUT_REQUIRED");
        expect(res.failure?.fieldIntent).toBe("firstName");
        expect(calls).toBe(1);
    });
    it("does not call somRepair on a successful upload (deterministic path unchanged)", async () => {
        let calls = 0;
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([field({ label: "Resume", type: "file", required: false })]),
            profile: { files: { resume: "C:/cv/resume.pdf" } },
            allowFinalSubmit: false,
            uploadFile: async () => ({ ok: true }),
            somRepair: async () => { calls++; return { ok: false, changed: false }; },
        };
        const res = await executeRecipe(recipe({ actions: [{ type: "UploadFile", fieldIntent: "resume" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(calls).toBe(0);
    });
});
describe("discovery-prompts parser", () => {
    const ctx = { platform: "workday", flow: "application", stepFingerprint: "fp1", model: "m" };
    it("preserves optionPath for SelectOptionPath", () => {
        const text = JSON.stringify({
            actions: [{ type: "SelectOptionPath", fieldIntent: "other", optionPath: ["A", "B"] }],
            confidence: 0.9,
        });
        const out = parseDiscoveryResponse(text, ctx);
        expect(out.recipe.actions[0].optionPath).toEqual(["A", "B"]);
    });
    it("rewrites 'files.resume' fieldIntent to 'resume'", () => {
        const text = JSON.stringify({ actions: [{ type: "UploadFile", fieldIntent: "files.resume" }], confidence: 0.9 });
        const out = parseDiscoveryResponse(text, ctx);
        expect(out.recipe.actions[0].fieldIntent).toBe("resume");
    });
    it("rewrites 'files.coverLetter' fieldIntent to 'coverLetter'", () => {
        const text = JSON.stringify({ actions: [{ type: "UploadFile", fieldIntent: "files.coverLetter" }], confidence: 0.9 });
        const out = parseDiscoveryResponse(text, ctx);
        expect(out.recipe.actions[0].fieldIntent).toBe("coverLetter");
    });
    it("rewrites resumePath / profile.resume / coverLetterPath variants", () => {
        const variants = [
            ["resumePath", "resume"],
            ["profile.resume", "resume"],
            ["coverLetterPath", "coverLetter"],
            ["profile.coverLetter", "coverLetter"],
        ];
        for (const [input, expected] of variants) {
            const text = JSON.stringify({ actions: [{ type: "UploadFile", fieldIntent: input }], confidence: 0.9 });
            const out = parseDiscoveryResponse(text, ctx);
            expect(out.recipe.actions[0].fieldIntent, `${input} → ${expected}`).toBe(expected);
        }
    });
    it("drops inline filePath when fieldIntent is present (no personal paths inlined)", () => {
        const text = JSON.stringify({
            actions: [{ type: "UploadFile", fieldIntent: "resume", filePath: "C:/secret/cv.pdf" }],
            confidence: 0.9,
        });
        const out = parseDiscoveryResponse(text, ctx);
        expect(out.recipe.actions[0].filePath).toBeUndefined();
        expect(out.recipe.actions[0].fieldIntent).toBe("resume");
    });
    it("preserves literal filePath only when there is no fieldIntent", () => {
        const text = JSON.stringify({
            actions: [{ type: "UploadFile", filePath: "/tmp/generic.pdf" }],
            confidence: 0.9,
        });
        const out = parseDiscoveryResponse(text, ctx);
        expect(out.recipe.actions[0].filePath).toBe("/tmp/generic.pdf");
    });
    it("rejects a response whose only action is an unsupported type (no silent complete)", () => {
        const text = JSON.stringify({ actions: [{ type: "AskUser", fieldIntent: "x" }], confidence: 0.9 });
        expect(() => parseDiscoveryResponse(text, ctx)).toThrow();
    });
    it("builds delta-only repair evidence around the failed field", () => {
        const msg = JSON.parse(buildRepairUserMessage({
            task: "apply",
            profileSchema: ["firstName", "school"],
            platformGuess: "workday",
            url: "https://x.wd5.myworkdayjobs.com/job/1",
            visibleFields: [
                { label: "First Name", type: "text", required: true },
                { label: "School", type: "prompt", required: true },
                { label: "Last Name", type: "text", required: true },
            ],
            visibleButtons: ["Save and Continue"],
            safetyPolicy: "policy",
            failedRecipe: recipe({ actions: [{ type: "SearchPromptAndSelect", fieldIntent: "school" }] }),
            failure: {
                fieldLabel: "School",
                fieldIntent: "school",
                blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "School did not commit" },
            },
            beforeSnapshot: {
                fields: [
                    { label: "First Name", filled: true },
                    { label: "School", filled: false, required: true },
                    { label: "Last Name", filled: true },
                ],
                buttons: ["Save and Continue"],
            },
            afterSnapshot: {
                fields: [
                    { label: "First Name", filled: true },
                    { label: "School", filled: false, required: true },
                    { label: "Last Name", filled: true },
                ],
                buttons: ["Save and Continue"],
            },
        }));
        expect(msg.relatedVisibleFields.map((f) => f.label)).toEqual(["School"]);
        expect(msg.beforeSnapshot.fields.map((f) => f.label)).toEqual(["School"]);
        expect(msg.alreadyVerifiedFields).toEqual(["First Name", "Last Name"]);
        expect(msg).not.toHaveProperty("ariaSnapshot");
    });
});
// ---------------------------------------------------------------------------
// Workspace read helpers (feed repair evidence)
// ---------------------------------------------------------------------------
describe("workspace repair-evidence read helpers", () => {
    let runDir;
    let ws;
    beforeEach(async () => { runDir = await mkdtemp(join(tmpdir(), "hanziws-ev-")); ws = new Workspace(runDir); await ws.init(); });
    afterEach(async () => { await rm(runDir, { recursive: true, force: true }); });
    it("readRecentIssues returns recently appended issues", async () => {
        await ws.appendIssue({ type: "recipe_run_failure", field: "School" });
        await ws.appendIssue({ type: "widget_no_network_candidates", fieldLabel: "Degree" });
        const issues = await ws.readRecentIssues(10);
        expect(issues.length).toBe(2);
        expect(issues.some((i) => i.field === "School")).toBe(true);
    });
    it("readRecentSelections returns selection-log entries with labels only", async () => {
        // selection-log is written to workspace/selection-log.jsonl by the resolver;
        // emulate by appending via the same JSONL path the resolver uses.
        const { SelectionLog } = await import("../selection-log.js");
        const log = new SelectionLog(ws.selectionLogPath);
        await log.append({
            ts: new Date().toISOString(), platform: "workday", fieldLabel: "school", fieldIntent: "school",
            desiredValue: "Stanford", matchingPolicy: "fuzzy_high",
            candidates: [{ label: "Stanford University", score: 1 }], chosenCandidate: "Stanford University",
            chosenScore: 1, verificationResult: "schema_saved",
        });
        const recent = await ws.readRecentSelections(10);
        expect(recent.length).toBe(1);
        expect(recent[0].candidates[0].label).toBe("Stanford University");
        // no raw value/id leaked
        expect(JSON.stringify(recent[0])).not.toContain("token");
    });
    it("read helpers return [] for a missing file (best-effort)", async () => {
        const fresh = new Workspace(await mkdtemp(join(tmpdir(), "hanziws-empty-")));
        expect(await fresh.readRecentIssues()).toEqual([]);
    });
});
// ---------------------------------------------------------------------------
// Primary-action advance verification
// ---------------------------------------------------------------------------
describe("recipe-executor primary-action advance verification", () => {
    it("advancedAfterPrimaryAction stays false and run fails when clickPrimary reports no advance", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([], { submitButton: { ref: "[r]", label: "Save and Continue" } }),
            profile: {},
            allowFinalSubmit: false,
            // simulate a click that did NOT advance the page
            clickPrimary: async () => ({ ok: false, advanced: false, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "did not advance" } }),
        };
        const res = await executeRecipe(recipe({ platform: "generic", actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.metrics?.advancedAfterPrimaryAction).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("VALUE_NOT_COMMITTED");
        // before/after snapshot summaries are attached for repair evidence
        expect(res.failure?.beforeSnapshot).toBeDefined();
        expect(res.failure?.afterSnapshot).toBeDefined();
    });
    it("a recipe whose primary action did not advance is not verified/trusted", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([], { submitButton: { ref: "[r]", label: "Save and Continue" } }),
            profile: {},
            allowFinalSubmit: false,
            clickPrimary: async () => ({ ok: false, advanced: false, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "no advance" } }),
        };
        const res = await executeRecipe(recipe({ platform: "generic", actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        const v = verifyRecipeRun({ outcome: res.outcome, recipe: recipe(), metrics: res.metrics });
        expect(v.pass).toBe(false);
    });
    it("default clickPrimary fails when the snapshot shows no meaningful change (only refs differ)", async () => {
        const sameUrl = "https://x.wd5.myworkdayjobs.com/job/1";
        let snap = 0;
        const ctx = {
            executeTool: noopTool,
            // Same url/fingerprint/stepTitle/buttons every snapshot — only the ref churns.
            snapshot: async () => { snap++; return layer([field({ ref: `[r${snap}]`, label: "First Name", value: "Jane", required: false })], { url: sameUrl, fingerprint: "fp-stable", stepTitle: "My Information", submitButton: { ref: `[s${snap}]`, label: "Save and Continue" } }); },
            profile: {},
            allowFinalSubmit: false,
        };
        const res = await executeRecipe(recipe({ platform: "generic", actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(res.ok).toBe(false);
        expect(res.metrics?.advancedAfterPrimaryAction).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("VALUE_NOT_COMMITTED");
    }, 8000);
    it("default clickPrimary succeeds on a same-URL step change (Workday-style stepTitle change)", async () => {
        const url = "https://x.wd5.myworkdayjobs.com/job/1";
        let advanced = false;
        const ctx = {
            executeTool: async (name) => { if (name === "computer")
                advanced = true; return { success: true, output: {} }; },
            // Same URL throughout; stepTitle changes after the click → advanced.
            snapshot: async () => layer([], {
                url,
                fingerprint: advanced ? "fp-step2" : "fp-step1",
                stepTitle: advanced ? "Experience" : "My Information",
                submitButton: { ref: "[s]", label: "Save and Continue" },
            }),
            profile: {},
            allowFinalSubmit: false,
        };
        const res = await executeRecipe(recipe({ platform: "generic", actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(res.metrics?.advancedAfterPrimaryAction).toBe(true);
    });
    it("default clickPrimary detects advance via required-field set change (same URL)", async () => {
        const url = "https://x.wd5.myworkdayjobs.com/job/1";
        let advanced = false;
        const ctx = {
            executeTool: async (name) => { if (name === "computer")
                advanced = true; return { success: true, output: {} }; },
            snapshot: async () => advanced
                ? layer([field({ label: "Phone", type: "text" })], { url, fingerprint: "f", stepTitle: "S", submitButton: { ref: "[s]", label: "Save and Continue" } })
                : layer([field({ label: "First Name", type: "text", value: "Jane" })], { url, fingerprint: "f", stepTitle: "S", submitButton: { ref: "[s]", label: "Save and Continue" } }),
            profile: {},
            allowFinalSubmit: false,
        };
        const res = await executeRecipe(recipe({ platform: "generic", actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(res.metrics?.advancedAfterPrimaryAction).toBe(true);
    });
    it("default clickPrimary succeeds on a URL change too", async () => {
        let advanced = false;
        const ctx = {
            executeTool: async (name) => { if (name === "computer")
                advanced = true; return { success: true, output: {} }; },
            snapshot: async () => layer([], {
                url: advanced ? "https://x.wd5.myworkdayjobs.com/job/1/step2" : "https://x.wd5.myworkdayjobs.com/job/1",
                submitButton: { ref: "[s]", label: "Save and Continue" },
            }),
            profile: {},
            allowFinalSubmit: false,
        };
        const res = await executeRecipe(recipe({ platform: "generic", actions: [{ type: "ClickPrimaryAction" }] }), ctx);
        expect(res.ok).toBe(true);
        expect(res.metrics?.advancedAfterPrimaryAction).toBe(true);
    });
});
// ---------------------------------------------------------------------------
// Email verification in recipe replay
// ---------------------------------------------------------------------------
describe("recipe-executor WaitForEmailVerification", () => {
    const emailRecipe = recipe({ platform: "generic", actions: [{ type: "WaitForEmailVerification" }] });
    it("blocks EMAIL_CREDENTIALS_REQUIRED when no verifier is configured", async () => {
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([]),
            profile: {},
            allowFinalSubmit: false,
            // no emailVerifier
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("EMAIL_CREDENTIALS_REQUIRED");
    });
    it("surfaces the verifier's blocker when it returns blocked", async () => {
        const verifier = async () => ({ status: "blocked", blocker: { errorCode: "EMAIL_AMBIGUOUS", message: "two emails" } });
        const ctx = {
            executeTool: noopTool,
            snapshot: async () => layer([]),
            profile: {},
            allowFinalSubmit: false,
            emailVerifier: verifier,
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("EMAIL_AMBIGUOUS");
    });
    it("navigates a magic link and succeeds only when the page changes", async () => {
        const before = "https://x.wd5.myworkdayjobs.com/job/1";
        const after = "https://x.wd5.myworkdayjobs.com/job/1/verified";
        let navigated = false;
        const navUrls = [];
        const tool = async (name, input) => {
            if (name === "navigate") {
                navigated = true;
                navUrls.push(String(input.url));
                return { success: true, output: {} };
            }
            return { success: true, output: {} };
        };
        const verifier = async () => ({ status: "selected", kind: "link", link: "https://verify.example/confirm?t=abc" });
        const ctx = {
            executeTool: tool,
            snapshot: async () => layer([], { url: navigated ? after : before }),
            profile: {},
            allowFinalSubmit: false,
            emailVerifier: verifier,
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(true);
        expect(navUrls[0]).toContain("verify.example");
        expect(res.metrics?.advancedAfterPrimaryAction).toBe(true);
    });
    it("fills an OTP code, clicks Verify, and succeeds when the step advances", async () => {
        let codeFilled = "";
        let verifyClicked = false;
        const cueLayer = layer([field({ label: "Verification Code", type: "text", required: false })], { title: "Verify your email", stepTitle: "Verify your email", submitButton: { ref: "[v]", label: "Verify" } });
        const doneLayer = layer([], { title: "My Information", stepTitle: "My Information" });
        const tool = async (name, input) => {
            if (name === "form_input") {
                codeFilled = String(input.value);
                return { success: true, output: {} };
            }
            if (name === "computer" && input.action === "left_click") {
                verifyClicked = true;
                return { success: true, output: {} };
            }
            if (name === "javascript_tool" && String(input.text).includes("committed"))
                return { success: true, output: { committed: true } };
            return { success: true, output: {} };
        };
        const verifier = async () => ({ status: "selected", kind: "code", code: "482913" });
        const ctx = {
            executeTool: tool,
            // cue layer until Verify is clicked, then the verification step is gone.
            snapshot: async () => (verifyClicked ? doneLayer : cueLayer),
            profile: {},
            allowFinalSubmit: false,
            emailVerifier: verifier,
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(true);
        expect(codeFilled).toBe("482913");
        expect(verifyClicked).toBe(true);
    });
    it("succeeds when entering the code alone clears the verification state (no button)", async () => {
        let filled = false;
        const cueLayer = layer([field({ label: "Verification Code", type: "text", required: false })], { title: "Enter the code we emailed", stepTitle: "Verify" });
        const doneLayer = layer([], { title: "Next Step", stepTitle: "Next Step" });
        const tool = async (name) => { if (name === "form_input")
            filled = true; return { success: true, output: {} }; };
        const verifier = async () => ({ status: "selected", kind: "code", code: "482913" });
        const ctx = {
            executeTool: tool,
            snapshot: async () => (filled ? doneLayer : cueLayer),
            profile: {},
            allowFinalSubmit: false,
            emailVerifier: verifier,
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(true);
    });
    it("fails when the code commits but verification state remains and there is no continue button", async () => {
        // Verification cue persists and the layer has NO buttons → cannot complete.
        const cue = layer([field({ label: "Verification Code", type: "text", required: false })], { title: "Verify your email", stepTitle: "Verify your email" });
        const tool = async (name, input) => {
            if (name === "javascript_tool" && String(input.text).includes("committed"))
                return { success: true, output: { committed: true } };
            return { success: true, output: {} };
        };
        const verifier = async () => ({ status: "selected", kind: "code", code: "482913" });
        const ctx = {
            executeTool: tool,
            snapshot: async () => cue, // never clears, no button
            profile: {},
            allowFinalSubmit: false,
            emailVerifier: verifier,
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("USER_INPUT_REQUIRED");
    });
    it("fails when the Verify button is clicked but the step does not advance or clear", async () => {
        const cue = layer([field({ label: "Verification Code", type: "text", required: false })], { title: "Verify your email", stepTitle: "Verify your email", submitButton: { ref: "[v]", label: "Verify" } });
        const tool = async (name, input) => {
            if (name === "javascript_tool" && String(input.text).includes("committed"))
                return { success: true, output: { committed: true } };
            return { success: true, output: {} };
        };
        const verifier = async () => ({ status: "selected", kind: "code", code: "482913" });
        const ctx = {
            executeTool: tool,
            snapshot: async () => cue, // identical every time — clicking Verify changes nothing
            profile: {},
            allowFinalSubmit: false,
            emailVerifier: verifier,
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("VALUE_NOT_COMMITTED");
    }, 8000);
    it("returns USER_INPUT_REQUIRED when a code is returned but no code input exists", async () => {
        const verifier = async () => ({ status: "selected", kind: "code", code: "482913" });
        const ctx = {
            executeTool: noopTool,
            // no text/code field present
            snapshot: async () => layer([field({ label: "Country", type: "select", required: false })]),
            profile: {},
            allowFinalSubmit: false,
            emailVerifier: verifier,
        };
        const res = await executeRecipe(emailRecipe, ctx);
        expect(res.ok).toBe(false);
        expect(res.failure?.blocker.errorCode).toBe("USER_INPUT_REQUIRED");
    });
});
