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
import { type EngineName } from "./engine-runner.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import type { EmailVerifier } from "../browser-agent/types.js";
import type { ModeDeps } from "./recipe-types.js";
import type { Workspace } from "./workspace.js";
import type { FinalRun } from "./final-run.js";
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
export declare function buildModeDeps(params: BuildModeDepsParams): Promise<BuiltModeDeps>;
