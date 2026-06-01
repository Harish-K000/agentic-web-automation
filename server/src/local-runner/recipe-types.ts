/**
 * Local-Runner Mode Architecture — shared types
 *
 * Webwright-style learning local runner. The LLM is the developer/recipe-writer
 * brain (discovery + repair); the deterministic runtime executes and verifies.
 *
 * These types define the seams that make the mode router testable without a
 * real browser or a real LLM:
 *   - DeveloperBrain   — the LLM abstraction (discover / repair). Fakeable.
 *   - ModeDeps         — the dependencies the state machine drives. Fakeable.
 *
 * The underlying Recipe / RecipeStore live in browser-agent (types.ts /
 * recipes/store.ts) and are reused, not duplicated.
 */

import type { Recipe } from "../browser-agent/types.js";
import type { BlockerInfo } from "../browser-agent/types.js";
import type { TaskOutcome } from "../browser-agent/runtime.js";

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

export type RunMode = "auto" | "discover" | "recipe" | "repair" | "orchestrator" | "explore" | "autopilot";

export const ALL_MODES: RunMode[] = ["auto", "discover", "recipe", "repair", "orchestrator", "explore", "autopilot"];

/** Parse a --mode value, defaulting to "auto" for missing/invalid input. */
export function parseMode(raw: string | undefined): RunMode {
  const v = (raw ?? "").trim().toLowerCase();
  return (ALL_MODES as string[]).includes(v) ? (v as RunMode) : "auto";
}

// ---------------------------------------------------------------------------
// Mode events — every transition is explicit and logged (no hidden fallback)
// ---------------------------------------------------------------------------

export interface ModeEvent {
  ts: string;
  /** e.g. "auto:check_recipe", "recipe:run", "recipe:fail", "repair:start". */
  phase: string;
  detail?: Record<string, any>;
}

export interface ModeResult {
  mode: RunMode;
  status: "complete" | "blocked" | "error" | "max_steps" | "cancelled";
  outcome?: TaskOutcome;
  blocker?: BlockerInfo;
  recipeId?: string;
  /** The explicit chain of mode transitions taken. */
  events: ModeEvent[];
}

// ---------------------------------------------------------------------------
// Recipe failure — identifies the single failed widget/field, not the page
// ---------------------------------------------------------------------------

export interface RecipeFailure {
  /** The field/widget that failed (label). */
  fieldLabel?: string;
  /** The field intent, if known. */
  fieldIntent?: string;
  /** The strategy that failed (search_with_enter, etc.) if applicable. */
  failedStrategy?: string;
  /** Structured blocker describing why. */
  blocker: BlockerInfo;
  /** Step index where the failure occurred. */
  step?: number;
  /** Redacted snapshot summary BEFORE the failing action (no field values). */
  beforeSnapshot?: Record<string, any>;
  /** Redacted snapshot summary AFTER the failing action (no field values). */
  afterSnapshot?: Record<string, any>;
}

/** Replay diagnostics produced by the executor, consumed by the verifier. */
export interface ReplayMetrics {
  /** Labels of required (non-optional) actions that could not be performed. */
  skippedRequiredActions: string[];
  /** Required-field labels still unfilled in the final snapshot. */
  requiredMissingAfterReplay: string[];
  /** Whether a successful primary action advanced the page. */
  advancedAfterPrimaryAction: boolean;
}

export interface RecipeRunResult {
  ok: boolean;
  outcome: TaskOutcome;
  /** Present when ok === false — identifies only the failed widget/field. */
  failure?: RecipeFailure;
  /** Replay diagnostics for the verifier (present on both ok and failure). */
  metrics?: ReplayMetrics;
}

// ---------------------------------------------------------------------------
// Verification report — the trust gate
// ---------------------------------------------------------------------------

export interface VerificationCheck {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface VerificationReport {
  pass: boolean;
  trustedForLocalUse: boolean;
  checks: VerificationCheck[];
  /** Was a final submit clicked during this run? Must be false to trust. */
  finalSubmitClicked: boolean;
  /** Any unresolved blocker prevents trust. */
  unresolvedBlocker?: BlockerInfo;
  /** Required actions the executor skipped (could not perform). */
  skippedRequiredActions?: string[];
  /** Required-field labels still missing after replay. */
  requiredMissingAfterReplay?: string[];
  /** Count of required fields missing in the final snapshot. */
  finalSnapshotRequiredMissing?: number;
  /** Whether a primary action advanced the page. */
  advancedAfterPrimaryAction?: boolean;
  summary: string;
}

// ---------------------------------------------------------------------------
// Discovery / Repair I/O (consumed by DeveloperBrain)
// ---------------------------------------------------------------------------

/** Redacted, structured evidence handed to the LLM developer brain. */
export interface DiscoveryEvidence {
  task: string;
  /** Profile KEY names only — never values. */
  profileSchema: string[];
  platformGuess: string;
  url: string;
  stepTitle?: string;
  /** Visible field summaries (label, type, required) — no values. */
  visibleFields: Array<{ label: string; type: string; required: boolean; automationId?: string }>;
  visibleButtons: string[];
  overlayState?: { hasOverlay: boolean; title?: string };
  ariaSnapshot?: string;
  /** Widget fingerprints / known schemas summary (no raw API bodies). */
  widgetSchemas?: Array<{ fieldLabel: string; endpointPattern: string; requiresEnter: boolean }>;
  /** Network candidate summaries — labels only, no raw values/ids. */
  networkCandidates?: Array<{ field: string; sampleLabels: string[] }>;
  /** Negative memory: strategies already known to fail this run. */
  negativeMemory?: Array<{ fieldLabel: string; failedStrategies: string[] }>;
  /** Human-readable safety policy summary. */
  safetyPolicy: string;
}

export interface RepairEvidence extends DiscoveryEvidence {
  /** The recipe that failed. */
  failedRecipe: Recipe;
  /** The single field/widget that failed. */
  failure: RecipeFailure;
  /** Redacted before/after snapshot summaries. */
  beforeSnapshot?: Record<string, any>;
  afterSnapshot?: Record<string, any>;
  /** Recent issues.jsonl entries (already redacted). */
  recentIssues?: Array<Record<string, any>>;
  /** Recent selection-log entries (label + score only). */
  recentSelections?: Array<Record<string, any>>;
}

/** What the developer brain returns from discovery. */
export interface DiscoveryOutput {
  /** Generated recipe actions (semantic, no DOM refs). */
  recipe: Recipe;
  /** Optional generated adapter/script source (TypeScript text). */
  generatedAdapter?: string;
  /** Field-intent mapping the model decided on. */
  fieldIntents?: Array<{ label: string; intent: string; widgetType: string }>;
  /** Verification rules the model proposes. */
  verificationRules?: string[];
  /** Blocker conditions the model proposes. */
  blockerRules?: string[];
  /** Model confidence 0..1. */
  confidence: number;
  notes?: string;
}

/** What the developer brain returns from repair. */
export interface RepairOutput {
  /** The patched recipe (whole recipe, but ideally only the failed widget changed). */
  recipe: Recipe;
  /** Which field/widget the patch targeted. */
  patchedField?: string;
  /** Explanation of what strategy changed. */
  explanation: string;
  generatedAdapter?: string;
  confidence: number;
}

/**
 * The LLM developer/recipe-writer brain. Production wraps callLLM; tests inject
 * a fake. The brain is NEVER asked "what click next?" — only to generate or
 * patch reusable recipe/adapter logic.
 */
export interface DeveloperBrain {
  discover(evidence: DiscoveryEvidence): Promise<DiscoveryOutput>;
  repair(evidence: RepairEvidence): Promise<RepairOutput>;
}

// ---------------------------------------------------------------------------
// Discovery / Repair result wrappers
// ---------------------------------------------------------------------------

export interface DiscoveryResult {
  ok: boolean;
  recipe?: Recipe;
  outcome?: TaskOutcome;
  verification?: VerificationReport;
  blocker?: BlockerInfo;
}

export interface RepairResult {
  ok: boolean;
  recipe?: Recipe;
  outcome?: TaskOutcome;
  verification?: VerificationReport;
  blocker?: BlockerInfo;
  explanation?: string;
}

/**
 * Result of the autopilot navigator — a multi-page journey planner that
 * classifies each page and delegates to the recipe/orchestrator Actor,
 * auth-flow, aggregators, or a bounded reasoning step.
 */
export interface NavigatorResult {
  status: "complete" | "blocked" | "max_moves" | "error";
  blocker?: BlockerInfo;
  movesUsed: number;
  visitedUrls: string[];
}

// ---------------------------------------------------------------------------
// Mode router dependencies — the seam the state machine drives
// ---------------------------------------------------------------------------

export interface ModeDeps {
  /** Load a TRUSTED recipe for the current page, or null if none. */
  loadTrustedRecipe(): Promise<Recipe | null>;
  /** Execute a recipe deterministically (no LLM). */
  runRecipe(recipe: Recipe): Promise<RecipeRunResult>;
  /** Run discovery (LLM generates a recipe, runs + verifies + saves if pass). */
  discover(): Promise<DiscoveryResult>;
  /** Repair a failed recipe (LLM patches the failed widget, reruns, verifies). */
  repair(failure: RecipeFailure, recipe: Recipe): Promise<RepairResult>;
  /** Run the legacy deterministic orchestrator path (comparison only). */
  runOrchestrator(): Promise<TaskOutcome>;
  /**
   * Webwright-style scratch exploration for unknown sites (optional). Writes
   * scratch probes ONLY inside the workspace, converts findings into a semantic
   * recipe, replays it deterministically, and saves only if verified. Never
   * executes model-generated code as the trusted runtime.
   */
  explore?(): Promise<DiscoveryResult>;
  /**
   * Top-level autonomous navigator (optional). A Skyvern-style Planner loop
   * that perceives each page (hybrid DOM + vision), classifies it, and
   * delegates to the recipe/orchestrator Actor, auth-flow, aggregators, or a
   * bounded reasoning step — across the full multi-page journey from an
   * arbitrary URL to a completed application.
   */
  autopilot?(): Promise<NavigatorResult>;
  /** Emit an explicit mode-transition event (logged to events.jsonl). */
  emit(event: ModeEvent): void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Blocker error codes that are safety-sensitive — never auto-repair these. */
export const SAFETY_BLOCKER_CODES = new Set<string>([
  "FINAL_SUBMIT_CONFIRMATION_REQUIRED",
  "SENSITIVE_DATA_REQUIRED",
  "AUTH_REQUIRED",
  "USER_INPUT_REQUIRED",
  "EMAIL_CREDENTIALS_REQUIRED",
]);

export function isSafetyBlocker(blocker: BlockerInfo | undefined): boolean {
  return !!blocker && SAFETY_BLOCKER_CODES.has(blocker.errorCode);
}

export function nowIso(): string {
  return new Date().toISOString();
}
