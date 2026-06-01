/**
 * Mode Router — the local-runner state machine.
 *
 * ONE clear state machine, no hidden fallback chains:
 *
 *   orchestrator → run the legacy deterministic path (comparison only)
 *   recipe       → run a trusted recipe; if missing/failed → structured blocker
 *   discover     → LLM writes a recipe, run+verify+save; fail → blocker
 *   repair       → LLM patches a failed recipe, rerun+verify+save; fail → blocker
 *   auto:
 *       trusted recipe exists      → recipe
 *       no trusted recipe          → discover
 *       recipe fails               → repair
 *       repair fails               → blocker
 *       discover fails             → blocker
 *       safety-sensitive decision  → blocker (never auto-repaired)
 *
 * Every transition is emitted as an explicit ModeEvent. The router never falls
 * back to a low-level read_page/computer LLM loop.
 */

import type { BlockerInfo } from "../browser-agent/types.js";
import {
  type RunMode,
  type ModeDeps,
  type ModeResult,
  type ModeEvent,
  type RecipeRunResult,
  isSafetyBlocker,
  nowIso,
} from "./recipe-types.js";

export async function runModeRouter(mode: RunMode, deps: ModeDeps): Promise<ModeResult> {
  const events: ModeEvent[] = [];
  const emit = (phase: string, detail?: Record<string, any>) => {
    const ev: ModeEvent = { ts: nowIso(), phase, detail };
    events.push(ev);
    deps.emit(ev);
  };

  emit("router:start", { mode });

  switch (mode) {
    case "orchestrator":
      return runOrchestratorMode(deps, emit, events);
    case "recipe":
      return runRecipeMode(deps, emit, events);
    case "discover":
      return runDiscoverMode(deps, emit, events);
    case "repair":
      return runRepairMode(deps, emit, events);
    case "explore":
      return runExploreMode(deps, emit, events);
    case "autopilot":
      return runAutopilotMode(deps, emit, events);
    case "auto":
    default:
      return runAutoMode(deps, emit, events);
  }
}

// ---------------------------------------------------------------------------
// autopilot mode — top-level autonomous navigator (multi-page journey)
// ---------------------------------------------------------------------------

async function runAutopilotMode(deps: ModeDeps, emit: Emit, events: ModeEvent[]): Promise<ModeResult> {
  emit("autopilot:start");
  if (!deps.autopilot) {
    const blocker: BlockerInfo = {
      errorCode: "NAVIGATOR_STUCK",
      message: "Autopilot mode is not available (no navigator configured).",
    };
    emit("autopilot:unavailable");
    return { mode: "autopilot", status: "blocked", blocker, events };
  }
  const result = await deps.autopilot();
  // Navigator emits its own fine-grained move events via deps.emit; map its
  // terminal result onto the mode-router's status vocabulary.
  const status: ModeResult["status"] =
    result.status === "complete" ? "complete"
    : result.status === "max_moves" ? "max_steps"
    : result.status === "error" ? "error"
    : "blocked";
  emit("autopilot:done", { status: result.status, movesUsed: result.movesUsed, visited: result.visitedUrls.length });
  return { mode: "autopilot", status, blocker: result.blocker, events };
}

// ---------------------------------------------------------------------------
// explore mode — Webwright-style scratch exploration for unknown sites
// ---------------------------------------------------------------------------

async function runExploreMode(deps: ModeDeps, emit: Emit, events: ModeEvent[]): Promise<ModeResult> {
  emit("explore:start");
  if (!deps.explore) {
    const blocker: BlockerInfo = {
      errorCode: "DISCOVERY_FAILED",
      message: "Explore mode is not available (no explorer configured).",
    };
    emit("explore:unavailable");
    return { mode: "explore", status: "blocked", blocker, events };
  }
  const result = await deps.explore();
  if (result.ok) {
    emit("explore:complete", { recipeId: result.recipe?.id, verified: result.verification?.pass });
    return {
      mode: "explore",
      status: result.outcome?.status ?? "complete",
      outcome: result.outcome,
      recipeId: result.recipe?.id,
      events,
    };
  }
  const blocker: BlockerInfo =
    result.blocker ?? { errorCode: "DISCOVERY_FAILED", message: "Exploration did not produce a verified recipe." };
  emit("explore:fail", { blocker: blocker.errorCode });
  return { mode: "explore", status: "blocked", outcome: result.outcome, blocker, events };
}

type Emit = (phase: string, detail?: Record<string, any>) => void;

// ---------------------------------------------------------------------------
// orchestrator mode — comparison only
// ---------------------------------------------------------------------------

async function runOrchestratorMode(deps: ModeDeps, emit: Emit, events: ModeEvent[]): Promise<ModeResult> {
  emit("orchestrator:run");
  const outcome = await deps.runOrchestrator();
  emit("orchestrator:done", { status: outcome.status });
  return {
    mode: "orchestrator",
    status: outcome.status,
    outcome,
    blocker: outcome.blocker,
    events,
  };
}

// ---------------------------------------------------------------------------
// recipe mode — trusted recipe only; no discover/repair fallback
// ---------------------------------------------------------------------------

async function runRecipeMode(deps: ModeDeps, emit: Emit, events: ModeEvent[]): Promise<ModeResult> {
  emit("recipe:check");
  const recipe = await deps.loadTrustedRecipe();
  if (!recipe) {
    const blocker: BlockerInfo = {
      errorCode: "NO_TRUSTED_RECIPE",
      message: "No trusted recipe exists for this page. Run --mode discover first.",
    };
    emit("recipe:no_trusted_recipe");
    return { mode: "recipe", status: "blocked", blocker, events };
  }

  emit("recipe:run", { recipeId: recipe.id });
  const res = await deps.runRecipe(recipe);
  if (res.ok) {
    emit("recipe:complete", { recipeId: recipe.id });
    return { mode: "recipe", status: "complete", outcome: res.outcome, recipeId: recipe.id, events };
  }

  // In explicit recipe mode we do NOT auto-repair — return the structured blocker.
  emit("recipe:fail", { recipeId: recipe.id, blocker: res.failure?.blocker.errorCode });
  return {
    mode: "recipe",
    status: "blocked",
    outcome: res.outcome,
    blocker: res.failure?.blocker ?? res.outcome.blocker,
    recipeId: recipe.id,
    events,
  };
}

// ---------------------------------------------------------------------------
// discover mode — LLM writes a recipe
// ---------------------------------------------------------------------------

async function runDiscoverMode(deps: ModeDeps, emit: Emit, events: ModeEvent[]): Promise<ModeResult> {
  emit("discover:start");
  const result = await deps.discover();
  if (result.ok) {
    emit("discover:complete", { recipeId: result.recipe?.id, verified: result.verification?.pass });
    return {
      mode: "discover",
      status: result.outcome?.status ?? "complete",
      outcome: result.outcome,
      recipeId: result.recipe?.id,
      events,
    };
  }

  const blocker: BlockerInfo =
    result.blocker ?? { errorCode: "DISCOVERY_FAILED", message: "Discovery could not produce a verified recipe." };
  emit("discover:fail", { blocker: blocker.errorCode });
  return { mode: "discover", status: "blocked", outcome: result.outcome, blocker, events };
}

// ---------------------------------------------------------------------------
// repair mode — LLM patches a failed recipe
// ---------------------------------------------------------------------------

async function runRepairMode(deps: ModeDeps, emit: Emit, events: ModeEvent[]): Promise<ModeResult> {
  emit("repair:check");
  const recipe = await deps.loadTrustedRecipe();
  if (!recipe) {
    const blocker: BlockerInfo = {
      errorCode: "NO_TRUSTED_RECIPE",
      message: "No recipe exists to repair. Run --mode discover first.",
    };
    emit("repair:no_recipe");
    return { mode: "repair", status: "blocked", blocker, events };
  }

  // Run it once to obtain the failing widget/field as repair evidence.
  emit("repair:run_to_find_failure", { recipeId: recipe.id });
  const res = await deps.runRecipe(recipe);
  if (res.ok) {
    emit("repair:nothing_to_repair", { recipeId: recipe.id });
    return { mode: "repair", status: "complete", outcome: res.outcome, recipeId: recipe.id, events };
  }

  return repairFrom(deps, emit, events, "repair", recipe, res);
}

// ---------------------------------------------------------------------------
// auto mode — the full state machine
// ---------------------------------------------------------------------------

async function runAutoMode(deps: ModeDeps, emit: Emit, events: ModeEvent[]): Promise<ModeResult> {
  emit("auto:check_recipe");
  const recipe = await deps.loadTrustedRecipe();

  if (!recipe) {
    // No trusted recipe → discover.
    emit("auto:discover");
    const result = await deps.discover();
    if (result.ok) {
      emit("auto:discover_complete", { recipeId: result.recipe?.id });
      return {
        mode: "auto",
        status: result.outcome?.status ?? "complete",
        outcome: result.outcome,
        recipeId: result.recipe?.id,
        events,
      };
    }
    const blocker = result.blocker ?? { errorCode: "DISCOVERY_FAILED" as const, message: "Discovery failed." };
    emit("auto:discover_failed", { blocker: blocker.errorCode });
    return { mode: "auto", status: "blocked", outcome: result.outcome, blocker, events };
  }

  // Trusted recipe → recipe mode.
  emit("auto:recipe", { recipeId: recipe.id });
  const res = await deps.runRecipe(recipe);
  if (res.ok) {
    emit("auto:recipe_complete", { recipeId: recipe.id });
    return { mode: "auto", status: "complete", outcome: res.outcome, recipeId: recipe.id, events };
  }

  // Recipe failed. If the failure is a safety-sensitive decision, STOP — never
  // auto-repair a safety stop (final submit, sensitive data, auth, user input).
  const failBlocker = res.failure?.blocker ?? res.outcome.blocker;
  if (isSafetyBlocker(failBlocker)) {
    emit("auto:safety_stop", { blocker: failBlocker?.errorCode });
    return { mode: "auto", status: "blocked", outcome: res.outcome, blocker: failBlocker, recipeId: recipe.id, events };
  }

  // Otherwise → repair.
  emit("auto:recipe_failed_enter_repair", { recipeId: recipe.id, blocker: failBlocker?.errorCode });
  return repairFrom(deps, emit, events, "auto", recipe, res);
}

// ---------------------------------------------------------------------------
// Shared repair execution
// ---------------------------------------------------------------------------

async function repairFrom(
  deps: ModeDeps,
  emit: Emit,
  events: ModeEvent[],
  mode: RunMode,
  recipe: import("../browser-agent/types.js").Recipe,
  res: RecipeRunResult
): Promise<ModeResult> {
  const failure = res.failure ?? {
    blocker: res.outcome.blocker ?? { errorCode: "VALUE_NOT_COMMITTED", message: "Recipe failed." },
  };

  // Safety blockers are never repaired.
  if (isSafetyBlocker(failure.blocker)) {
    emit("repair:safety_stop", { blocker: failure.blocker.errorCode });
    return { mode, status: "blocked", outcome: res.outcome, blocker: failure.blocker, recipeId: recipe.id, events };
  }

  emit("repair:start", { recipeId: recipe.id, field: failure.fieldLabel });
  const repaired = await deps.repair(failure, recipe);

  if (repaired.ok) {
    emit("repair:complete", { recipeId: repaired.recipe?.id ?? recipe.id });
    return {
      mode,
      status: repaired.outcome?.status ?? "complete",
      outcome: repaired.outcome,
      recipeId: repaired.recipe?.id ?? recipe.id,
      events,
    };
  }

  const blocker: BlockerInfo =
    repaired.blocker ?? { errorCode: "REPAIR_FAILED", message: "Repair could not fix the recipe." };
  emit("repair:failed", { blocker: blocker.errorCode });
  return { mode, status: "blocked", outcome: repaired.outcome ?? res.outcome, blocker, recipeId: recipe.id, events };
}
