/**
 * Verification
 *
 * After every semantic action, confirm the page actually changed in the
 * expected way before moving on.  Verification is the loop-guard's evidence
 * source: a failed verification increments the loop-guard fail count.
 *
 * Verification modes:
 *   - value      : a field now holds the expected value / chip
 *   - navigated  : URL changed (after Save and Continue / Apply)
 *   - overlay    : overlay is gone (after DismissOverlay)
 *   - required   : the required-missing count decreased (after FillField)
 *   - no-errors  : no validation errors are shown
 */
import type { ExecuteToolFn, VerificationResult, ActiveLayer } from "../types.js";
export declare function verifyValueCommitted(executeTool: ExecuteToolFn, expectedValue: string, tabId?: number): Promise<VerificationResult>;
export declare function verifyNavigated(executeTool: ExecuteToolFn, beforeUrl: string, hint?: string, timeoutMs?: number, tabId?: number): Promise<VerificationResult>;
export declare function verifyOverlayDismissed(executeTool: ExecuteToolFn, tabId?: number): Promise<VerificationResult>;
/**
 * Verify required-field count decreased after a fill.
 * Compares prior layer's requiredMissing to the fresh layer's.
 */
export declare function verifyRequiredDecreased(before: ActiveLayer, after: ActiveLayer): VerificationResult;
export declare function verifyNoValidationErrors(executeTool: ExecuteToolFn, tabId?: number): Promise<VerificationResult>;
