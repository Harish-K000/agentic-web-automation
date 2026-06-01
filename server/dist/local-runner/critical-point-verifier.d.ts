/**
 * Critical-Point Verifier
 *
 * DOM-first "are we actually done?" check before declaring success. Inspired by
 * Webwright's self-reflection gate, but cheap: it uses DOM/runtime evidence and
 * only flags `needsVisionVerification` when the evidence is genuinely ambiguous
 * (the caller may then make ONE Qwen3-VL call). It never calls a model itself.
 */
import type { BlockerInfo } from "../browser-agent/types.js";
import type { VerificationCheck } from "./recipe-types.js";
export interface CriticalVerifyInput {
    /** Final-snapshot signals (DOM-derived). */
    finalLayer: {
        requiredMissing: number;
        hasValidationErrors?: boolean;
    };
    /** Did the flow include a file upload, and did it succeed? */
    hadUpload: boolean;
    resumePathExists?: boolean;
    uploadSucceeded?: boolean;
    /** Did the flow include an emailed code/link step, and did it succeed? */
    emailRequired: boolean;
    emailSucceeded?: boolean;
    /** Final-submit safety. */
    finalSubmitClicked: boolean;
    allowFinalSubmit: boolean;
    /** Did a primary action run, and did the page verifiably advance? */
    hadPrimaryAction: boolean;
    advancedAfterPrimaryAction: boolean;
    /** Any unresolved blocker carried from replay. */
    unresolvedBlocker?: BlockerInfo;
}
export interface CriticalVerifyReport {
    pass: boolean;
    checks: VerificationCheck[];
    /** True when DOM evidence is ambiguous → caller may do ONE vision check. */
    needsVisionVerification: boolean;
    ambiguousReasons: string[];
    summary: string;
}
export declare function verifyCriticalPoints(input: CriticalVerifyInput): CriticalVerifyReport;
