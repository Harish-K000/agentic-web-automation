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
export async function verifyValueCommitted(executeTool, expectedValue, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    const result = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const want = ${JSON.stringify(expectedValue.toLowerCase())};
      // Check inputs, chips, selected text
      const probes = document.querySelectorAll(
        'input, [aria-selected="true"], [data-automation-id*="selected"], [class*="chip"]'
      );
      for (const p of probes) {
        const v = ((p.value || p.textContent || '') + '').toLowerCase();
        if (v.includes(want) || (want.length > 4 && want.includes(v) && v.length > 4)) {
          return { committed: true };
        }
      }
      return { committed: false };
    })()`,
        ...tabArgs,
    });
    const committed = result.output?.committed === true;
    return {
        ok: committed,
        evidence: committed
            ? `Value "${expectedValue}" is present in the field.`
            : `Value "${expectedValue}" not found in any field.`,
        errorType: committed ? undefined : "VALUE_NOT_COMMITTED",
    };
}
export async function verifyNavigated(executeTool, beforeUrl, hint, timeoutMs = 4000, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const r = await executeTool("javascript_tool", {
            action: "javascript_exec",
            text: "location.href",
            ...tabArgs,
        });
        const url = r.output ?? "";
        const changed = url !== beforeUrl;
        const matchesHint = !hint || new RegExp(hint, "i").test(url);
        if (changed && matchesHint) {
            return { ok: true, evidence: `Navigated to ${url}` };
        }
        await sleep(250);
    }
    return {
        ok: false,
        evidence: `URL did not change from ${beforeUrl} within ${timeoutMs}ms.`,
        errorType: "VALUE_NOT_COMMITTED",
    };
}
export async function verifyOverlayDismissed(executeTool, tabId) {
    const { detectOverlay } = await import("../perception/overlay-detector.js");
    const overlay = await detectOverlay(executeTool, tabId);
    return {
        ok: !overlay.hasOverlay,
        evidence: overlay.hasOverlay
            ? `Overlay "${overlay.overlayTitle ?? overlay.overlayType}" is still present.`
            : "Overlay dismissed.",
        errorType: overlay.hasOverlay ? "OVERLAY_BLOCKING" : undefined,
    };
}
/**
 * Verify required-field count decreased after a fill.
 * Compares prior layer's requiredMissing to the fresh layer's.
 */
export function verifyRequiredDecreased(before, after) {
    const ok = after.requiredMissing < before.requiredMissing;
    return {
        ok,
        evidence: ok
            ? `Required-missing dropped from ${before.requiredMissing} to ${after.requiredMissing}.`
            : `Required-missing did not decrease (${before.requiredMissing} → ${after.requiredMissing}).`,
        errorType: ok ? undefined : "VALUE_NOT_COMMITTED",
    };
}
export async function verifyNoValidationErrors(executeTool, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    const r = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const errs = document.querySelectorAll(
        '[data-automation-id*="error" i], [role="alert"], [aria-invalid="true"], .error-message, [class*="errorMessage"]'
      );
      const messages = Array.from(errs)
        .map(e => e.textContent.replace(/\\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 5);
      return { hasErrors: messages.length > 0, messages };
    })()`,
        ...tabArgs,
    });
    const hasErrors = r.output?.hasErrors === true;
    return {
        ok: !hasErrors,
        evidence: hasErrors
            ? `Validation errors: ${(r.output.messages ?? []).join("; ")}`
            : "No validation errors.",
    };
}
function sleep(ms) {
    return new Promise((res) => setTimeout(res, ms));
}
