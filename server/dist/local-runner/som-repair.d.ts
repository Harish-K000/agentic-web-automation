/**
 * Set-of-Mark (SoM) vision repair — local Playwright runner ONLY.
 *
 * This is the optional "SOTA" layer that runs ONLY when deterministic
 * perception/action fails or is ambiguous (see SOM_TRIGGER_BLOCKERS). It marks
 * the visible interactive elements with numbers, asks the model to pick a mark
 * (vision screenshot when supported, else a numbered structured page map), then
 * executes a single deterministic Playwright action against that mark.
 *
 * It NEVER:
 *   - replaces recipe replay,
 *   - runs before the active snapshot / widget resolver,
 *   - exposes low-level page-read tools, CSS-selector guessing, or arbitrary JS,
 *   - lets the model invent selectors (it may only choose a real mark id).
 *
 * Loop guard: at most ONE attempt per failed action, THREE per page, with
 * negative memory so a mark that already failed for a blocker is not retried.
 */
import type { Page } from "playwright-core";
import type { BlockerInfo } from "../browser-agent/types.js";
import { type CallLLMParams } from "../llm/client.js";
export type { SomMark, GeneratedMarks } from "../browser-agent/perception/vision/element-highlighter.js";
export interface ElementMeta {
    interactive: boolean;
    visible: boolean;
    disabled: boolean;
    width: number;
    height: number;
    inViewport: boolean;
    covered: boolean;
}
/** Decide whether an element qualifies as a SoM mark. Pure. */
export declare function isMarkable(m: ElementMeta): boolean;
export type SomDecisionKind = "click_mark" | "type_mark" | "press_key" | "dismiss_overlay" | "cannot_decide";
export interface SomDecision {
    decision: SomDecisionKind;
    mark: number | null;
    text: string | null;
    key: string | null;
    reason: string;
}
export interface SomBrainInput {
    task: string;
    failedAction: string;
    blocker: BlockerInfo;
    snapshotSummary: Record<string, any>;
    marks: SomMark[];
    /** Present only when a vision model will consume it. */
    screenshotBase64?: string;
    visionSupported: boolean;
}
export interface SomBrain {
    decide(input: SomBrainInput): Promise<SomDecision>;
}
/** Deterministic Playwright execution of a validated decision. */
export interface SomExecutor {
    run(decision: SomDecision, marks: SomMark[]): Promise<{
        ok: boolean;
        detail?: string;
    }>;
}
export declare const SOM_TRIGGER_BLOCKERS: Set<string>;
export declare function isSomTriggerBlocker(code: string | undefined): boolean;
export declare class SomGuard {
    private readonly maxPerPage;
    private pageAttempts;
    private actionTried;
    private failedMarks;
    constructor(maxPerPage?: number);
    /** May we attempt SoM for this failed action right now? */
    canAttempt(actionKey: string): boolean;
    recordAttempt(actionKey: string): void;
    markFailed(blocker: string, mark: number | null): void;
    hasMarkFailed(blocker: string, mark: number | null): boolean;
    get attempts(): number;
}
/** Parse a model response into a strict SomDecision. Throws on no JSON. */
export declare function parseSomDecision(text: string): SomDecision;
/** Validate a decision against the REAL marks — the model may only pick a real id. */
export declare function validateDecision(decision: SomDecision, marks: SomMark[]): {
    ok: boolean;
    error?: string;
};
export interface SomRepairInput {
    task: string;
    failedAction: string;
    blocker: BlockerInfo;
    actionKey: string;
    snapshotSummary: Record<string, any>;
    guard: SomGuard;
    visionSupported: boolean;
    generateMarks: () => Promise<{
        marks: SomMark[];
        screenshotBase64?: string;
        cleanup: () => Promise<void>;
    }>;
    brain: SomBrain;
    executor: SomExecutor;
    /** Returns true if the failed field/action verifiably changed afterwards. */
    verifyChanged: () => Promise<boolean>;
    onPayload?: (event: Record<string, any>) => void;
    onMarks?: (marks: SomMark[]) => void;
    onScreenshot?: (base64: string) => Promise<void> | void;
    onLive?: (patch: {
        somRepairAttempts: number;
        lastSomDecision?: string;
        lastSomBlocker?: string;
    }) => void;
}
export interface SomRepairResult {
    ok: boolean;
    changed: boolean;
    decision?: SomDecision;
    blocker?: BlockerInfo;
}
/**
 * Attempt a single SoM repair for a failed action. Always cleans up overlays.
 */
export declare function attemptSomRepair(input: SomRepairInput): Promise<SomRepairResult>;
export declare function createPlaywrightSomExecutor(page: Page, timeoutMs?: number): SomExecutor;
export declare function buildSomSystemPrompt(): string;
/** The active provider supports image input (vision). */
export declare function providerSupportsVision(): boolean;
type CallLLMFn = (params: CallLLMParams) => Promise<{
    content: Array<{
        type: string;
        text?: string;
    }>;
}>;
/**
 * Production SoM brain backed by callLLM. Includes the screenshot as an image
 * block ONLY when the active model supports vision; otherwise the numbered mark
 * metadata serves as a structured page map (text-only models like Bedrock/Kimi).
 */
export declare function createLlmSomBrain(opts?: {
    model?: string;
    callLLMFn?: CallLLMFn;
}): SomBrain;
export declare function buildSomUserMessage(input: SomBrainInput): string;
