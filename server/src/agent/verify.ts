/**
 * agent/verify.ts — confirm actions took effect via re-snapshot.
 *
 * Simpler than the old verify.ts (which used executeTool+javascript_tool): we
 * re-run captureSnapshot and diff the relevant element's value. URL change is
 * checked with a direct evaluate().
 */

import { captureSnapshot, type Snapshot } from "../perception/snapshot.js";
import type { CdpLike } from "../browser/cdp.js";

export interface VerifyResult {
  ok: boolean;
  evidence: string;
}

/**
 * Verify a field fill committed by checking the element's value in a fresh snapshot.
 * Falls back to a broader page scan when the element can't be located by id.
 */
export async function verifyFill(
  cdp: CdpLike,
  elementId: number,
  expectedValue: string,
): Promise<VerifyResult> {
  const snap = await captureSnapshot(cdp).catch(() => null);
  if (!snap) return { ok: false, evidence: "Re-snapshot failed" };

  const el = snap.elements.find((e) => e.id === elementId);
  if (el) {
    const got = el.value?.toLowerCase() ?? "";
    const want = expectedValue.toLowerCase();
    if (got.includes(want) || (want.length > 3 && want.includes(got) && got.length > 3)) {
      return { ok: true, evidence: `Value "${expectedValue}" committed` };
    }
    return { ok: false, evidence: `Element ${elementId} value "${el.value}" ≠ "${expectedValue}"` };
  }

  // Element not found by id (DOM mutated) — accept if any visible element carries the value
  const anyHasValue = snap.elements.some((e) => {
    const v = (e.value ?? "").toLowerCase();
    const w = expectedValue.toLowerCase();
    return v.includes(w) && w.length > 3;
  });
  return anyHasValue
    ? { ok: true, evidence: `Value "${expectedValue}" found on page (element recycled)` }
    : { ok: false, evidence: `Value "${expectedValue}" not found on page after fill` };
}

/**
 * Verify navigation happened by polling location.href.
 */
export async function verifyNavigation(
  cdp: CdpLike,
  beforeUrl: string,
  timeoutMs = 5000,
): Promise<VerifyResult> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await cdp.send<any>("Runtime.evaluate", {
        expression: "location.href",
        returnByValue: true,
      });
      const url = res?.result?.value ?? "";
      if (url && url !== beforeUrl) {
        return { ok: true, evidence: `Navigated to ${url}` };
      }
    } catch {
      // ignore
    }
    await sleep(250);
  }
  return { ok: false, evidence: `URL did not change from ${beforeUrl} within ${timeoutMs}ms` };
}

/**
 * Take a snapshot and return the URL + element count (cheap health check).
 */
export async function snapshotHealthCheck(cdp: CdpLike): Promise<Snapshot | null> {
  return captureSnapshot(cdp).catch(() => null);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
