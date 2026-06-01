/**
 * Recipe Executor
 *
 * Deterministically REPLAYS a Recipe's semantic actions against the live page.
 * Unlike the orchestrator (which scans every required field and plans from
 * scratch), the executor follows the recipe's learned action order, resolving
 * each action's target field and value at RUNTIME from a fresh active snapshot.
 *
 * Guarantees:
 *   - Never uses DOM refs or exact URLs from the recipe — only the recipe's
 *     fieldIntent. The concrete ref comes from the LIVE snapshot each run.
 *   - Dropdown option labels are matched by policy (widget resolver / adapters),
 *     never hardcoded — so option-label drift does not require a recipe rewrite.
 *   - Reuses the orchestrator's executeFieldAction so adapter/widget behavior is
 *     identical to a fresh run.
 *   - A required (non-optional) recipe action whose field is ABSENT is a
 *     structured failure — never silently skipped to a false "complete".
 *   - After all actions, a FINAL snapshot is verified: required fields must be
 *     zero (or the page advanced, or we stopped on a clean final-submit gate).
 *   - Applies the same safety policy: sensitive fields and unauthorized final
 *     submit return structured blockers.
 *   - Identifies only the single failed field/widget on failure, with before/
 *     after snapshot summaries for repair evidence.
 */
import type { ActiveLayer, ButtonNode, EmailVerifier, ExecuteToolFn, FieldNode, Recipe, SemanticAction, WidgetResolver } from "../browser-agent/types.js";
import type { TaskOutcome } from "../browser-agent/runtime.js";
import { type ExecOutcome } from "../browser-agent/orchestrator.js";
import type { RecipeRunResult, RecipeFailure } from "./recipe-types.js";
export interface RecipeExecutorContext {
    executeTool: ExecuteToolFn;
    /** Build a fresh active snapshot (Playwright-native or JS extraction). */
    snapshot: () => Promise<ActiveLayer>;
    profile: Record<string, any>;
    widgetResolver?: WidgetResolver;
    allowFinalSubmit: boolean;
    /** Emailed-code verifier (Gmail IMAP). When present, WaitForEmailVerification
     *  is handled autonomously; when absent it blocks EMAIL_CREDENTIALS_REQUIRED. */
    emailVerifier?: EmailVerifier;
    /** Original task text (for company/job-title hints). */
    task?: string;
    /** Freeform context (for company/job-title hints). */
    context?: string;
    /** Session start time for email selection windowing. Defaults to now. */
    sessionStart?: Date;
    signal?: AbortSignal;
    onEvent?: (event: Record<string, any>) => void;
    onPayload?: (event: Record<string, any>) => void;
    /** Field-action executor seam (defaults to the orchestrator's). Injectable for tests. */
    execField?: (action: SemanticAction, field: FieldNode, executeTool: ExecuteToolFn, platform: string, widgetResolver?: WidgetResolver) => Promise<ExecOutcome>;
    /** Primary-action click seam (defaults to the real adapter click). The
     *  final-submit SAFETY GATE runs before this and cannot be bypassed.
     *  `advanced` MUST only be true when the page/step verifiably changed. */
    clickPrimary?: (layer: ActiveLayer, platform: string) => Promise<PrimaryActionOutcome>;
    /** Upload seam (defaults to the real adapter upload). Injectable for tests. */
    uploadFile?: (filePath: string, field: FieldNode | undefined, platform: string) => Promise<ExecOutcome>;
    /** Nested-menu select seam (defaults to the deterministic resolver). Injectable for tests. */
    selectPath?: (optionPath: string[], field: FieldNode, platform: string) => Promise<ExecOutcome>;
    /**
     * Optional Set-of-Mark vision repair. Invoked ONLY when a deterministic
     * action fails, at most once per failed action. Returns whether the page
     * state changed (so replay can continue). The closure itself enforces the
     * trigger policy + per-page cap and performs all logging/cleanup.
     */
    somRepair?: (input: {
        failure: RecipeFailure;
        actionKey: string;
    }) => Promise<{
        ok: boolean;
        changed: boolean;
    }>;
}
/** Outcome of a primary action. `advanced` proves the page/step actually changed. */
export interface PrimaryActionOutcome extends ExecOutcome {
    advanced?: boolean;
    /** Human-readable reason the page was (or was not) considered advanced. */
    advanceEvidence?: string;
}
/**
 * Execute a recipe's actions in order. Returns a RecipeRunResult; on failure
 * the RecipeFailure names only the field/widget that failed.
 */
export declare function executeRecipe(recipe: Recipe, ctx: RecipeExecutorContext): Promise<RecipeRunResult>;
/**
 * Snapshot-based advance detection. Compares two layers for a MEANINGFUL change
 * (not just data-hanzi-id ref churn). Returns advanced + human-readable evidence.
 */
export declare function detectAdvance(before: ActiveLayer, after: ActiveLayer): {
    advanced: boolean;
    evidence: string;
};
/**
 * Find the button that commits an email-verification step. Prefers explicit
 * verification verbs, falling back to generic advance buttons / submitButton.
 */
export declare function findVerificationContinueButton(layer: ActiveLayer): ButtonNode | undefined;
export type { TaskOutcome };
