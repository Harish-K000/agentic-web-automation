/**
 * Orchestrator — the main task loop.
 *
 * The orchestrator OWNS perception, planning, action, and verification.  No
 * low-level browser tool is ever exposed to an LLM; the orchestrator decides
 * which fields to fill and how, using:
 *
 *   – the active snapshot (overlay-aware perception)
 *   – the platform adapter (Workday / Greenhouse / generic)
 *   – deterministic value resolution from the profile
 *   – the virtual-list scanner / search-prompt handler for hard widgets
 *   – verification after every action
 *   – the loop guard to refuse repeated failing actions
 *   – the recipe store for reusable Webwright-style replay
 *
 * Step cycle:
 *   1. Build active snapshot.
 *   2. If an overlay is active → DismissOverlay or act on the overlay
 *      (e.g. click "Apply Manually").
 *   3. Else map current step → list required fields → resolve values → fill by
 *      intent (text / select / phone-code / search-prompt / radio).
 *   4. Verify each fill; loop-guard on repeated failures.
 *   5. When required count reaches 0 → ClickPrimaryAction (Save and Continue).
 *   6. Verify navigation; detect submitted confirmation → complete.
 *   7. Stop with a structured blocker if the loop guard trips or a field needs
 *      user input.
 */
import type { OrchestratorParams, OrchestratorResult, ActiveLayer, SemanticAction, BlockerInfo, FieldNode, ExecuteToolFn, EmailVerifier } from "./types.js";
export declare function runOrchestrator(params: OrchestratorParams): Promise<OrchestratorResult>;
/**
 * Plan the semantic action for a single field. Returns null if no profile
 * value is available for the field.
 */
export declare function planFieldAction(field: FieldNode, profile: Record<string, any>, platform: string): SemanticAction | null;
export interface ExecOutcome {
    ok: boolean;
    blocker?: BlockerInfo;
}
export declare function executeFieldAction(action: SemanticAction, field: FieldNode, executeTool: ExecuteToolFn, platform: string, widgetResolver?: import("./types.js").WidgetResolver): Promise<ExecOutcome>;
export declare function isAuthGate(layer: ActiveLayer): boolean;
export declare function isFilled(f: FieldNode): boolean;
/** Detect a page that wants an emailed OTP code or magic-link confirmation. */
export declare function needsEmailVerification(layer: ActiveLayer): boolean;
/** Find the input that should receive an emailed OTP code. */
export declare function findCodeField(layer: ActiveLayer): FieldNode | undefined;
export interface EmailVerificationOutcome {
    /** "advanced" = navigated a magic link; "filled" = entered an OTP code; "blocked" = could not proceed. */
    status: "advanced" | "filled" | "blocked";
    blocker?: BlockerInfo;
}
/**
 * Consume one email-verification step: call the injected Gmail verifier, then
 * either navigate the magic link or fill the OTP code into the page. Shared by
 * the orchestrator loop AND the autopilot auth-flow so behavior never drifts.
 *
 * Pure of loop/guard concerns — the caller owns retry/guard bookkeeping.
 */
export declare function consumeEmailVerification(layer: ActiveLayer, executeTool: ExecuteToolFn, emailVerifier: EmailVerifier | undefined, hints: {
    task?: string;
    sessionStart: Date;
}): Promise<EmailVerificationOutcome>;
/** Best-effort hostname label, e.g. "nvidia" from nvidia.wd5.myworkdayjobs.com. */
export declare function hostnameLabel(url: string): string | undefined;
/** Pull a "company: X" / "job title: Y" style hint out of the freeform task. */
export declare function extractHint(task: string, key: string): string | undefined;
export declare function isApplicationComplete(layer: ActiveLayer): boolean;
export declare function deriveSearch(value: string): string;
