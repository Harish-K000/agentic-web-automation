/**
 * Autopilot Navigator — the top-level Planner loop.
 *
 * Skyvern-v2-style perceive → classify → delegate → validate over the FULL
 * multi-page journey from an arbitrary URL to a completed application. It never
 * fills fields itself: it classifies each page and delegates to the existing
 * deterministic Actor (trusted recipe replay → orchestrator), auth-flow,
 * aggregator follower, captcha gate, or a bounded reasoning step (step-brain).
 *
 * All delegation targets are injected so the loop is unit-testable with fakes.
 * Safety blockers from the Actor bubble up unchanged.
 */
import type { ActiveLayer, BlockerInfo, Recipe } from "../../browser-agent/types.js";
import type { TaskOutcome } from "../../browser-agent/runtime.js";
import type { NavigatorResult, RecipeRunResult, DiscoveryResult, ModeEvent } from "../recipe-types.js";
import type { PageClassification } from "./page-classifier.js";
/** Uniform result for navigator sub-handlers (login/signup/captcha/aggregator). */
export interface HandlerResult {
    ok: boolean;
    blocker?: BlockerInfo;
    /** Set when the handler reached a terminal success (application complete). */
    done?: boolean;
}
export interface AggregatorResult extends HandlerResult {
    /** The ATS URL navigated to, if the apply link was followed. */
    navigatedTo?: string;
}
export interface NavigatorDeps {
    task: string;
    profile: Record<string, any>;
    /** Fresh DOM snapshot of the current page. */
    snapshot: () => Promise<ActiveLayer>;
    /** Hybrid DOM+vision classification (pre-bound with its own deps). */
    classify: (layer: ActiveLayer) => Promise<PageClassification>;
    /** Load a trusted recipe for the current page, or null. */
    loadTrustedRecipe: () => Promise<Recipe | null>;
    /** Replay a trusted recipe deterministically. */
    runRecipe: (recipe: Recipe) => Promise<RecipeRunResult>;
    /** Run the deterministic orchestrator over the current form (multi-page). */
    runActorForForm: () => Promise<TaskOutcome>;
    /**
     * Discover + run a generated recipe for the current page (LLM writes a recipe
     * incl. any Apply / sign-in / Apply-Manually nav steps, then replays it).
     * Preferred over the bare orchestrator for ATS pages with no trusted recipe,
     * because it handles the job-listing → application-form transition.
     */
    discover?: () => Promise<DiscoveryResult>;
    /** Sign in to an existing account. */
    handleSignIn?: (layer: ActiveLayer) => Promise<HandlerResult>;
    /** Create a new account (+ email verification). */
    handleSignUp?: (layer: ActiveLayer) => Promise<HandlerResult>;
    /** Pause for human CAPTCHA solve, then resume. */
    handleCaptcha?: (layer: ActiveLayer) => Promise<HandlerResult>;
    /** Follow an aggregator/github apply link to the company ATS. */
    followAggregator?: (layer: ActiveLayer) => Promise<AggregatorResult>;
    /** Bounded one-move reasoning for unknown/navigation pages. */
    takeStep: (context: string) => Promise<{
        status: "complete" | "error" | "max_steps";
        answer: string;
    }>;
    /**
     * LLM fill-fallback (optional). When the deterministic Actor (recipe /
     * discover / orchestrator) returns a NON-safety blocker on an ATS form page,
     * the navigator hands the live page to the reference-style agent loop so it
     * can read the DOM and complete the page itself (fill fields + Save/Continue),
     * stopping before final Submit. This is the primary "un-stick" mechanism.
     */
    fillForm?: (context: string) => Promise<{
        status: "complete" | "error" | "max_steps";
        answer: string;
    }>;
    /**
     * LLM auth-step (optional). When the deterministic handleSignIn fails (e.g.
     * Workday's multi-step email→password or email→create-account flows), the
     * navigator falls back to this LLM-driven handler that reads the page and
     * drives the FULL auth flow (email entry → password / create account → STOP
     * when past the login gate). This is tried BEFORE handleSignUp so the LLM
     * can decide whether to sign in or create an account.
     */
    handleAuth?: (context: string) => Promise<{
        status: "complete" | "error" | "max_steps";
        answer: string;
    }>;
    /**
     * Deterministically start the application from an ATS landing/listing page
     * (e.g. Workday: navigate to /apply + click "Apply Manually"). Called before
     * discover when an ats-form page has no form fields yet, so the listing→form
     * transition never depends on LLM discovery emitting the Apply click.
     */
    startApplication?: (layer: ActiveLayer) => Promise<HandlerResult>;
    emit: (event: ModeEvent) => void;
    onPayload?: (event: Record<string, any>) => void;
    signal?: AbortSignal;
    /** Hard budget of planner moves (default 25). */
    maxMoves?: number;
    /** Consecutive `unknown` moves before giving up (default 5). */
    maxConsecutiveUnknown?: number;
    /** Model name for BrowserAgent think() calls (step-brain / unknown pages). */
    model?: string;
    /** When true, use the ReAct BrowserAgent loop; false = legacy switch (default true). */
    useAgentLoop?: boolean;
    /** Live Playwright page — required for stabilizationWait + robustClick in agent loop. */
    page?: import("playwright-core").Page;
}
export declare function runNavigator(deps: NavigatorDeps): Promise<NavigatorResult>;
