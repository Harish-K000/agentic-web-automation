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
    if (valuesMatch(el.value ?? "", expectedValue)) {
      return { ok: true, evidence: `Value "${expectedValue}" committed` };
    }
    return { ok: false, evidence: `Element ${elementId} value "${el.value}" ≠ "${expectedValue}"` };
  }

  // Element not found by id (DOM mutated) — accept if any visible element carries the value
  const anyHasValue = snap.elements.some((e) => valuesMatch(e.value ?? "", expectedValue));
  return anyHasValue
    ? { ok: true, evidence: `Value "${expectedValue}" found on page (element recycled)` }
    : { ok: false, evidence: `Value "${expectedValue}" not found on page after fill` };
}

/**
 * Format-tolerant value comparison for fill verification. The field's displayed
 * value often differs in format from the profile value we typed (dates, phones),
 * so strict substring matching produces false negatives that trip the loop guard.
 *
 * Matches when ANY of:
 *  1. one normalized string contains the other (plain text, partial fills);
 *  2. their digit sequences contain one another (phones, IDs — handles country
 *     codes and punctuation, e.g. "+1 555-123-4567" vs "5551234567");
 *  3. they carry the same multiset of numeric components (reordered date formats,
 *     e.g. "2024-05-15" vs "05/15/2024").
 *
 * Abbreviation mappings (e.g. "California" → "CA") are intentionally NOT handled:
 * they are ambiguous ("CA" = California or Canada) and unsafe to guess generically.
 */
export function valuesMatch(rawGot: string, rawWant: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const got = norm(rawGot);
  const want = norm(rawWant);
  if (!want) return got === "";
  if (!got) return false;

  // 1. substring (the original behavior)
  if (got.includes(want)) return true;
  if (want.length > 3 && got.length > 3 && want.includes(got)) return true;

  // 2. digit sequences (phones / numeric IDs)
  const dg = got.replace(/\D/g, "");
  const dw = want.replace(/\D/g, "");
  if (dg.length >= 4 && dw.length >= 4 && (dg.includes(dw) || dw.includes(dg))) return true;

  // 3. same set of numeric components, order-independent (date formats)
  const tg = got.match(/\d+/g) ?? [];
  const tw = want.match(/\d+/g) ?? [];
  if (tg.length >= 2 && tg.length === tw.length) {
    const sg = [...tg].sort().join(",");
    const sw = [...tw].sort().join(",");
    if (sg === sw) return true;
  }

  return false;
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
