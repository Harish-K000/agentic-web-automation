/**
 * Mode Deps (browser-backed)
 *
 * Builds the ModeDeps the mode router drives, wired to a REAL engine handle,
 * the RecipeStore, the LLM developer brain, and the per-run Workspace.
 *
 * One engine handle is opened for the whole run; snapshots compute the
 * reusable step fingerprint (from field intents + widget types, never the job
 * URL or DOM refs) for recipe lookup. Deterministic runs reuse the handle.
 *
 * This module is the integration seam — it needs a live browser, so it is not
 * unit-tested; the state machine and runners it composes are tested with fakes.
 */

import { createEngine, type EngineName } from "./engine-runner.js";
import { BrowserAgentRuntime, type TaskOutcome } from "../browser-agent/runtime.js";
import { buildActiveSnapshot } from "../browser-agent/perception/active-snapshot.js";
import { detectPlatform } from "../browser-agent/adapters/platform-detect.js";
import { classifyFieldIntent } from "../browser-agent/adapters/workday.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import type { ActiveLayer, EmailVerifier, Recipe } from "../browser-agent/types.js";
import type { ModeDeps, RecipeFailure, DiscoveryEvidence, RepairEvidence } from "./recipe-types.js";
import { makeRecipeRunner } from "./recipe-runner.js";
import { makeDiscoveryRunner } from "./discovery-runner.js";
import { makeRepairRunner } from "./repair-runner.js";
import { createLlmDeveloperBrain } from "./developer-brain.js";
import { makeExploreRunner } from "./explore-runner.js";
import { resolveRouting } from "./model-router.js";
import { safetyPolicySummary } from "./safety-policy.js";
import { executeRecipe as runRecipeActions, detectAdvance } from "./recipe-executor.js";
import { runNavigator, type NavigatorDeps } from "./navigator/navigator.js";
import { classifyPage } from "./navigator/page-classifier.js";
import { takeNavStep } from "./navigator/step-brain.js";
import { handleSignIn, handleSignUp, type AuthFlowDeps } from "./navigator/auth-flow.js";
import { captchaGate } from "./navigator/captcha-gate.js";
import { PasswordStore } from "./navigator/password-store.js";
import { resolveAggregatorType, ingest as ingestAggregator, pickEntry } from "./aggregators/index.js";
import { callLLM } from "../llm/client.js";
import { join } from "path";
import { isFilled } from "../browser-agent/orchestrator.js";
import { startApplication as workdayStartApplication } from "../browser-agent/adapters/workday.js";
import { generateSetOfMarks } from "./som-overlay.js";
import {
  attemptSomRepair,
  SomGuard,
  createLlmSomBrain,
  createPlaywrightSomExecutor,
  providerSupportsVision,
  isSomTriggerBlocker,
} from "./som-repair.js";
import type { RecipeRunResult } from "./recipe-types.js";
import type { Workspace } from "./workspace.js";
import type { FinalRun } from "./final-run.js";
import { verifyCriticalPoints } from "./critical-point-verifier.js";
import {
  criticalPointForPayload,
  accumulateCriticalFacts,
  buildCriticalVerifyInput,
  initCriticalFacts,
  type CriticalFacts,
} from "./final-run-mapping.js";

export interface BuildModeDepsParams {
  engine: EngineName;
  task: string;
  url?: string;
  context?: string;
  profile: Record<string, any>;
  flow?: string;
  debugPort: number;
  maxSteps?: number;
  emailVerifier?: EmailVerifier;
  allowFinalSubmit: boolean;
  model?: string;
  recipeStore: RecipeStore;
  workspace: Workspace;
  /** Final-run artifact folder (final_runs/run_NNN). Optional. */
  finalRun?: FinalRun;
  screenshotSink?: (base64: string) => Promise<void> | void;
  /** Stealth mode (CDP engine): skip Runtime.enable + human-like mouse/timing. */
  stealth?: boolean;
}

export interface BuiltModeDeps {
  deps: ModeDeps;
  close: () => Promise<void>;
  /**
   * Run DOM-first critical-point verification for the run and write
   * final_verification.json. No-op when no finalRun was provided.
   */
  finalize: () => Promise<void>;
}

export async function buildModeDeps(params: BuildModeDepsParams): Promise<BuiltModeDeps> {
  const flow = params.flow ?? "application";

  // Role-based model routing. A role-specific env var (e.g.
  // LOCAL_RUNNER_DISCOVERY_MODEL) overrides the --model fallback; vision roles
  // never receive a text-only --model. Surfaced to live.json for auditing.
  const routing = resolveRouting(params.model);
  await params.workspace.updateLive({ routing: routing as unknown as Record<string, string> });

  const handle = await createEngine(params.engine, {
    debugPort: params.debugPort,
    url: params.url,
    screenshotSink: params.screenshotSink,
    selectionLogPath: params.workspace.selectionLogPath,
    onWidgetEvent: (event) => void params.workspace.appendIssue(event),
    stealth: params.stealth,
  });

  const snapshot = async (): Promise<ActiveLayer> => {
    const snapFn = (handle as any).snapshotFn as ((rootSel?: string) => Promise<ActiveLayer>) | undefined;
    return snapFn ? snapFn() : buildActiveSnapshot(handle.executeTool);
  };

  const platformFor = (layer: ActiveLayer) => detectPlatform(params.url ?? layer.url, "");

  /** Run the FULL deterministic orchestrator (orchestrator mode only). */
  const runOrchestrator = async (): Promise<TaskOutcome> => {
    const runtime = new BrowserAgentRuntime();
    const sessionId = `${params.engine}-${Date.now().toString(36)}`;
    runtime.createSession({
      sessionId,
      executeTool: handle.executeTool,
      profile: params.profile,
      emailVerifier: params.emailVerifier,
      snapshotFn: (handle as any).snapshotFn,
      widgetResolver: (handle as any).widgetResolver,
      allowFinalSubmit: params.allowFinalSubmit,
      onStep: (e) => void params.workspace.appendEvent({ kind: "orchestrator_step", ...e }),
    });
    return runtime.runTask(sessionId, { task: params.task, url: params.url, context: params.context });
  };

  // ── Set-of-Mark vision repair (Playwright engine only) ─────────────────────
  // Built ONCE per recipe run so the SomGuard's per-page cap (3) applies across
  // the page's failed actions. Undefined for the CDP engine (no Playwright page).
  const somPage = (handle as any).page as import("playwright-core").Page | undefined;

  // ── Final-run critical points + verification state ─────────────────────────
  // Critical-point screenshots are captured ONLY at recognized milestones
  // (upload/email/transition/final-review/failure) — never per field.
  let criticalFacts: CriticalFacts = initCriticalFacts();
  let lastRunResult: RecipeRunResult | undefined;

  const captureCriticalScreenshot = async (): Promise<string | undefined> => {
    if (!somPage) return undefined; // CDP engine has no Playwright page
    try {
      const buf = await somPage.screenshot({ timeout: 4_000 });
      return buf.toString("base64");
    } catch {
      return undefined;
    }
  };

  const recordFinalRunPayload = async (event: Record<string, any>): Promise<void> => {
    if (!params.finalRun) return;
    await params.finalRun.appendExecutionLog(event);
    criticalFacts = accumulateCriticalFacts(criticalFacts, event);
    const point = criticalPointForPayload(event);
    if (!point) return;
    const shot = await captureCriticalScreenshot();
    if (shot) await params.finalRun.saveCriticalScreenshot(point, shot, { type: event.type });
    else await params.finalRun.recordCriticalPoint(point, { type: event.type });
  };

  // First-page-loaded milestone (once, at run start).
  if (params.finalRun) {
    const shot = await captureCriticalScreenshot();
    if (shot) await params.finalRun.saveCriticalScreenshot("first_page_loaded", shot);
    else await params.finalRun.recordCriticalPoint("first_page_loaded");
  }

  let somRepair: ((input: { failure: RecipeFailure; actionKey: string }) => Promise<{ ok: boolean; changed: boolean }>) | undefined;
  if (somPage) {
    const somGuard = new SomGuard(3);
    // Vision specialist for screenshot SoM; text model when the provider can't
    // take images (metadata-only repair). Never a text-only --model for vision.
    const somModel = providerSupportsVision() ? routing.somVisionModel : routing.somTextModel;
    const somBrain = createLlmSomBrain({ model: somModel });
    const somExecutor = createPlaywrightSomExecutor(somPage);
    const visionSupported = providerSupportsVision();
    somRepair = async ({ failure, actionKey }) => {
      // Deterministic-first: only trigger on the allowed blocker classes.
      if (!isSomTriggerBlocker(failure.blocker.errorCode)) return { ok: false, changed: false };
      const before = await snapshot();
      const r = await attemptSomRepair({
        task: params.task,
        failedAction: failure.fieldLabel ?? "action",
        blocker: failure.blocker,
        actionKey,
        snapshotSummary: {
          url: before.url,
          stepTitle: before.stepTitle,
          requiredMissing: before.requiredMissing,
          hasOverlay: before.hasOverlay,
          fields: before.fields.map((f) => f.label),
        },
        guard: somGuard,
        visionSupported,
        generateMarks: () => generateSetOfMarks(somPage, { withScreenshot: visionSupported }),
        brain: somBrain,
        executor: somExecutor,
        verifyChanged: async () => {
          const after = await snapshot();
          if (detectAdvance(before, after).advanced) return true;
          if (before.hasOverlay && !after.hasOverlay) return true;
          if (failure.fieldLabel) {
            const f = after.fields.find((x) => x.label === failure.fieldLabel);
            if (f && isFilled(f)) return true;
          }
          return false;
        },
        onPayload: (e) => void params.workspace.appendPayload(e),
        onMarks: (marks) => void params.workspace.appendSomMarks({ blocker: failure.blocker.errorCode, field: failure.fieldLabel, marks }),
        onScreenshot: (b64) => params.workspace.saveScreenshot(b64),
        onLive: (patch) => void params.workspace.updateLive(patch),
      });
      return { ok: r.ok, changed: r.changed };
    };
  }

  /** Replay a recipe's actions deterministically (recipe / discover / repair). */
  const executeRecipe = async (recipe: Recipe): Promise<RecipeRunResult> => {
    const res = await runRecipeActions(recipe, {
      executeTool: handle.executeTool,
      snapshot,
      profile: params.profile,
      widgetResolver: (handle as any).widgetResolver,
      allowFinalSubmit: params.allowFinalSubmit,
      emailVerifier: params.emailVerifier,
      task: params.task,
      context: params.context,
      sessionStart: new Date(),
      somRepair,
      onEvent: (event) => void params.workspace.appendEvent(event),
      onPayload: (event) => {
        void params.workspace.appendPayload(event);
        void recordFinalRunPayload(event); // execution log + critical points
      },
    });
    lastRunResult = res;
    return res;
  };

  const gatherDiscoveryEvidence = async (): Promise<DiscoveryEvidence> => {
    const layer = await snapshot();
    await params.workspace.appendActiveSnapshot({ phase: "discovery", ...layer });
    return {
      task: params.task,
      profileSchema: Object.keys(params.profile ?? {}),
      platformGuess: platformFor(layer),
      url: layer.url,
      stepTitle: layer.stepTitle,
      visibleFields: layer.fields.map((f) => ({
        label: f.label,
        type: f.type,
        required: f.required,
        automationId: f.automationId,
      })),
      visibleButtons: layer.buttons.map((b) => b.label),
      overlayState: { hasOverlay: layer.hasOverlay, title: layer.overlayTitle },
      safetyPolicy: safetyPolicySummary(),
    };
  };

  /**
   * Build redacted repair evidence: failed recipe + failed field + before/after
   * snapshots + recent issues + recent selections + widget schemas + network
   * candidate summaries + negative memory. No profile values, tokens, cookies,
   * or raw API bodies — only labels/scores/structural summaries.
   */
  const gatherRepairEvidence = async (recipe: Recipe, failure: RecipeFailure): Promise<RepairEvidence> => {
    const base = await gatherDiscoveryEvidence();
    const recentIssues = await params.workspace.readRecentIssues(15);
    const recentSelections = await params.workspace.readRecentSelections(15);

    // Widget schema summaries (no raw API bodies).
    const schemaStore = (handle as any).schemaStore as
      | { allSchemas: () => Array<{ fieldLabel: string; endpointPattern: string; requiresEnter: boolean }> }
      | undefined;
    const widgetSchemas = schemaStore
      ? schemaStore.allSchemas().map((s) => ({
          fieldLabel: s.fieldLabel,
          endpointPattern: s.endpointPattern,
          requiresEnter: s.requiresEnter,
        }))
      : undefined;

    // Network candidate summaries derived from recent selection-log entries
    // (labels only — never raw values/ids).
    const networkCandidates = recentSelections
      .filter((e) => Array.isArray(e.candidates) && e.candidates.length > 0)
      .map((e) => ({
        field: String(e.fieldLabel ?? e.fieldIntent ?? "unknown"),
        sampleLabels: (e.candidates as Array<{ label?: string }>).map((c) => String(c.label ?? "")).filter(Boolean).slice(0, 8),
      }));

    // Negative memory for the failed field (failed strategies this run).
    const negMem = (handle as any).negativeMemory as
      | { getFailedStrategies: (platform: string, label: string) => Set<string> }
      | undefined;
    let negativeMemory: Array<{ fieldLabel: string; failedStrategies: string[] }> | undefined;
    if (negMem && failure.fieldLabel) {
      const failed = [...negMem.getFailedStrategies(recipe.platform, failure.fieldLabel)];
      if (failed.length > 0) negativeMemory = [{ fieldLabel: failure.fieldLabel, failedStrategies: failed }];
    }

    return {
      ...base,
      failedRecipe: recipe,
      failure,
      beforeSnapshot: failure.beforeSnapshot,
      afterSnapshot: failure.afterSnapshot,
      recentIssues,
      recentSelections,
      widgetSchemas,
      networkCandidates: networkCandidates.length ? networkCandidates : undefined,
      negativeMemory,
    };
  };

  const brain = createLlmDeveloperBrain({
    model: params.model,
    discoveryModel: routing.discoveryModel,
    repairModel: routing.repairModel,
    flow,
    onPayload: (event) => void params.workspace.appendPayload(event),
  });

  const recipeRunner = makeRecipeRunner({
    executeRecipe,
    recipeStore: params.recipeStore,
    onEvent: (event) => void params.workspace.appendEvent(event),
  });

  const discoveryRunner = makeDiscoveryRunner({
    brain,
    gatherEvidence: gatherDiscoveryEvidence,
    // Verify the GENERATED recipe by actually replaying its actions.
    replayRecipe: executeRecipe,
    recipeStore: params.recipeStore,
    workspace: params.workspace,
    finalSubmitAllowed: params.allowFinalSubmit,
    model: routing.discoveryModel,
    onPayload: (event) => void params.workspace.appendPayload(event),
    onIssue: (event) => void params.workspace.appendIssue(event),
  });

  const repairRunner = makeRepairRunner({
    brain,
    gatherEvidence: (recipe: Recipe, failure: RecipeFailure) => gatherRepairEvidence(recipe, failure),
    // Verify the PATCHED recipe by replaying it.
    replayRecipe: executeRecipe,
    recipeStore: params.recipeStore,
    workspace: params.workspace,
    finalSubmitAllowed: params.allowFinalSubmit,
    model: routing.repairModel,
    onPayload: (event) => void params.workspace.appendPayload(event),
    onIssue: (event) => void params.workspace.appendIssue(event),
  });

  // ── Explore runner (Webwright-style scratch exploration for unknown sites) ──
  // Used only by --mode explore. Writes scratch ONLY inside the workspace,
  // synthesizes a SEMANTIC recipe, replays it deterministically, and saves only
  // if verified. Model-generated code is NEVER executed as the trusted runtime.
  const exploreRunner = makeExploreRunner({
    gatherEvidence: gatherDiscoveryEvidence,
    brain,
    replayRecipe: executeRecipe,
    recipeStore: params.recipeStore,
    workspaceDir: params.workspace.dir,
    writeScratch: (rel, content) => params.workspace.writeScratch(rel, content),
    finalSubmitAllowed: params.allowFinalSubmit,
    model: routing.discoveryModel,
    onPayload: (event) => void params.workspace.appendPayload(event),
    onIssue: (event) => void params.workspace.appendIssue(event),
  });

  const loadTrustedRecipe = async (): Promise<Recipe | null> => {
    const layer = await snapshot();
    const platform = platformFor(layer);
    const intents = layer.fields.map((f) => classifyFieldIntent(f.label));
    const widgetTypes = layer.fields.map((f) => f.type);
    const fp = RecipeStore.computeStepFingerprint(intents, widgetTypes);
    return params.recipeStore.getVerifiedRecipe(platform, flow, fp);
  };

  // ── Autopilot navigator (top-level autonomous journey) ─────────────────────
  // Hybrid perception: a JPEG screenshot for the vision-fallback classifier.
  const navScreenshot = async (): Promise<string | undefined> => {
    try {
      const r = await handle.executeTool("computer", { action: "screenshot" });
      return r.screenshot?.data;
    } catch {
      return undefined;
    }
  };

  const classify = (layer: ActiveLayer) =>
    classifyPage(layer, {
      callLLM: callLLM as unknown as Parameters<typeof classifyPage>[1]["callLLM"],
      visionModel: routing.navigatorVisionModel,
      screenshot: navScreenshot,
      onPayload: (e) => void params.workspace.appendPayload(e),
    });

  const passwordStore = new PasswordStore(join(process.cwd(), ".local-agent", "credentials"));
  const authSessionStart = new Date();
  const authDeps: AuthFlowDeps = {
    executeTool: handle.executeTool,
    profile: params.profile,
    snapshot,
    emailVerifier: params.emailVerifier,
    passwordStore,
    task: params.task,
    sessionStart: authSessionStart,
    onPayload: (e) => void params.workspace.appendPayload(e),
  };

  const autopilot = (): ReturnType<NonNullable<ModeDeps["autopilot"]>> => {
    const navDeps: NavigatorDeps = {
      task: params.task,
      profile: params.profile,
      snapshot,
      classify,
      loadTrustedRecipe,
      runRecipe: recipeRunner,
      runActorForForm: runOrchestrator,
      discover: discoveryRunner,
      startApplication: async (layer) => {
        // Deterministic listing→form entry. Workday has a dedicated flow
        // (navigate /apply + click "Apply Manually"); other ATSs let discover
        // emit the apply click.
        if (detectPlatform(layer.url, layer.rawDom ?? "") === "workday") {
          const r = await workdayStartApplication(handle.executeTool, layer.url);
          return { ok: r.ok, blocker: r.blocker };
        }
        return { ok: true };
      },
      handleSignIn: (layer) => handleSignIn(layer, authDeps),
      handleSignUp: (layer) => handleSignUp(layer, authDeps),
      followAggregator: async (layer) => {
        const type = resolveAggregatorType(layer.url);
        if (!type) {
          return { ok: false, blocker: { errorCode: "NAVIGATOR_STUCK", message: `Not a recognized aggregator: ${layer.url}` } };
        }
        const entries = await ingestAggregator(layer.url, { executeTool: handle.executeTool });
        const pick = pickEntry(entries, params.task);
        if (!pick) {
          return { ok: false, blocker: { errorCode: "NAVIGATOR_STUCK", message: "No applyable job link found on the aggregator page." } };
        }
        await params.workspace.appendPayload({ type: "navigator_aggregator_pick", source: pick.source, company: pick.company, role: pick.role, applyUrl: pick.applyUrl });
        await handle.executeTool("navigate", { url: pick.applyUrl, confirm_cross_domain: true });
        return { ok: true, navigatedTo: pick.applyUrl };
      },
      handleCaptcha: (layer) =>
        captchaGate(layer, {
          snapshot,
          onEvent: (phase, detail) => void params.workspace.appendEvent({ type: "mode_event", ts: new Date().toISOString(), phase, detail }),
          onLive: (patch) => void params.workspace.updateLive(patch),
        }),
      takeStep: (context: string) =>
        takeNavStep(context, {
          executeTool: handle.executeTool,
          model: routing.navigatorModel,
          profile: params.profile,
          onPayload: (e) => void params.workspace.appendPayload(e),
        }),
      emit: (event) => void params.workspace.appendEvent({ type: "mode_event", ...event }),
      onPayload: (e) => void params.workspace.appendPayload(e),
      maxMoves: params.maxSteps && params.maxSteps > 0 ? params.maxSteps : 25,
    };
    return runNavigator(navDeps);
  };

  const deps: ModeDeps = {
    loadTrustedRecipe,
    runRecipe: recipeRunner,
    discover: discoveryRunner,
    repair: repairRunner,
    explore: exploreRunner,
    runOrchestrator,
    autopilot,
    emit: (event) => void params.workspace.appendEvent({ type: "mode_event", ...event }),
  };

  /**
   * DOM-first critical-point verification, written to final_verification.json.
   * Uses replay metrics + accumulated milestone facts; calls no model. The
   * report may flag needsVisionVerification when DOM evidence is ambiguous.
   */
  const finalize = async (): Promise<void> => {
    if (!params.finalRun) return;
    const input = buildCriticalVerifyInput(criticalFacts, lastRunResult, params.allowFinalSubmit);
    const report = verifyCriticalPoints(input);
    await params.finalRun.writeFinalVerification({ ...report, facts: criticalFacts });
    await params.workspace.updateLive({
      phase: "final_verification",
      status: report.pass ? "verified" : report.needsVisionVerification ? "needs_vision" : "unverified",
    });
  };

  return { deps, close: () => handle.close().catch(() => {}), finalize };
}
