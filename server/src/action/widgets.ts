/**
 * action/widgets.ts — virtual-list scanner + fuzzy matching.
 *
 * Ported from browser-agent/execution/widgets/virtual-list.ts and
 * browser-agent/util/fuzzy.ts. Adapted to use CdpLike.send() + Runtime.evaluate
 * instead of executeTool("javascript_tool"). No other changes to logic.
 *
 * The virtual-list scanner handles ReactVirtualized (and Workday's
 * activeListContainer) where only a window of rows is mounted in the DOM. It
 * scrolls by index (aria-posinset/setsize) rather than wheel events, ranks
 * candidates via fuzzy matching, and returns a structured blocker on ambiguity.
 *
 * MIT attribution: pattern derived from browser-use (Apache-2.0) virtual scroll
 * and Stagehand (MIT) act flow. Code re-implemented, not copied.
 */

import type { CdpLike } from "../browser/cdp.js";
import { captureSnapshot } from "../perception/snapshot.js";

// ---------------------------------------------------------------------------
// Fuzzy matching (ported from browser-agent/util/fuzzy.ts)
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set([
  "and", "or", "of", "the", "a", "an", "select", "one", "required",
  "general", "please", "choose", "enter", "your", "for",
]);

export function normalizeText(s: string): string {
  return String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function tokenize(s: string): string[] {
  return normalizeText(s)
    .replace(/[()]/g, " ")
    .replace(/[^a-z0-9+]+/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP_WORDS.has(t))
    .map((t) => (t.endsWith("s") && t.length > 3 ? t.slice(0, -1) : t));
}

export function scoreOptionMatch(query: string, option: string): number {
  const q = normalizeText(query);
  const o = normalizeText(option);
  if (!q || !o) return 0;
  if (q === o) return 1;
  if (o.includes(q) || q.includes(o)) {
    const ratio = Math.min(q.length, o.length) / Math.max(q.length, o.length);
    return 0.7 + 0.25 * ratio;
  }
  const qt = tokenize(query);
  const ot = tokenize(option);
  if (!qt.length || !ot.length) return 0;
  let overlap = 0;
  for (const t of qt) {
    if (ot.some((x) => x === t || x.includes(t) || t.includes(x))) overlap++;
  }
  const overlapScore = overlap / Math.max(qt.length, 1);
  const penalty = Math.min(ot.length / Math.max(qt.length, 1), 5);
  return Math.min(0.69, (overlapScore / Math.sqrt(penalty)) * 0.69);
}

interface MatchResult { text: string; score: number; index: number }

export function rankCandidates(target: string, candidates: string[]): MatchResult[] {
  return candidates
    .map((text, index) => ({ text, score: scoreOptionMatch(target, text), index }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

const AUTO_SELECT_THRESHOLD = 0.82;
const AUTO_SELECT_MIN_SCORE = 0.62;
const AUTO_SELECT_MARGIN = 0.12;

export function autoSelect(target: string, candidates: string[]): string | null {
  const ranked = rankCandidates(target, candidates);
  if (!ranked.length) return null;
  const [best, second] = ranked;
  if (best.score >= AUTO_SELECT_THRESHOLD) return best.text;
  if (best.score >= AUTO_SELECT_MIN_SCORE && (!second || best.score - second.score >= AUTO_SELECT_MARGIN)) {
    return best.text;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Virtual-list scanner
// ---------------------------------------------------------------------------

export interface VirtualListResult {
  ok: boolean;
  selectedText?: string;
  errorCode?: string;
  message?: string;
  candidates?: Array<{ text: string; score: number }>;
}

const MAX_SCROLL_ITER = 60;
const SCROLL_SETTLE_MS = 80;

/**
 * Select from a ReactVirtualized / Workday aria-setsize list.
 * `listSelector` can be null to auto-detect inside an open popup.
 */
export async function selectFromVirtualList(
  cdp: CdpLike,
  listSelector: string | null,
  target: string,
): Promise<VirtualListResult> {
  // Step 1: resolve the container to a live objectId. Every subsequent op runs
  // via callFunctionOn(objectId), so a container inside a shadow root works (no
  // document.querySelector), and there's no stale window cache.
  const objectId = await resolveContainer(cdp, listSelector);
  if (!objectId) {
    return { ok: false, errorCode: "VIRTUAL_OPTION_NOT_FOUND", message: `No virtualized list container found` };
  }

  try {
    const meta = await callOn<{ rowHeight: number; totalRows: number; visibleCount: number; sizeKnown: boolean }>(
      cdp, objectId, FIND_META_FN,
    );
    const rowHeight = meta?.rowHeight ?? 32;
    const totalRows = meta?.totalRows ?? 0;
    const visibleCount = meta?.visibleCount ?? 8;
    const sizeKnown = meta?.sizeKnown ?? true;
    if (totalRows === 0) {
      return { ok: false, errorCode: "VIRTUAL_OPTION_NOT_FOUND", message: "List is empty or not open" };
    }

    // Step 2: scan all rows
    const seenOptions = new Map<number, string>();
    const windowSize = Math.max(visibleCount, 8);

    for (let iter = 0; iter < MAX_SCROLL_ITER; iter++) {
      const scrollPos = iter * Math.floor(windowSize * 0.7);
      // When the total is known we can stop once we've scrolled past it; when it
      // is unknown we rely on the stall check below (and MAX_SCROLL_ITER) instead.
      if (sizeKnown && scrollPos > totalRows) break;

      await callOn(cdp, objectId, SCROLL_FN, [scrollPos * rowHeight]);
      await sleep(SCROLL_SETTLE_MS);

      const rows = await callOn<Array<{ pos: number; label: string }>>(cdp, objectId, COLLECT_FN);
      if (!Array.isArray(rows)) continue;

      let newRows = 0;
      for (const row of rows) {
        if (row.pos && row.label && !seenOptions.has(row.pos)) {
          seenOptions.set(row.pos, row.label);
          newRows++;
        }
      }
      if (sizeKnown && seenOptions.size >= totalRows) break;
      // Stall detection: no new rows after a few windows means we've reached the
      // end. This is the only stop condition when the total size is unknown.
      if (newRows === 0 && iter > 3) break;
    }

    // Step 3: rank
    const candidates: Array<{ text: string; score: number; pos?: number }> = [];
    for (const [pos, label] of seenOptions) {
      const score = scoreOptionMatch(target, label);
      if (score > 0) candidates.push({ text: label, score, pos });
    }
    candidates.sort((a, b) => b.score - a.score);

    if (!candidates.length) {
      return { ok: false, errorCode: "VIRTUAL_OPTION_NOT_FOUND", message: `"${target}" not found in ${seenOptions.size} rows` };
    }

    const [best, second] = candidates;
    const confident = best.score >= AUTO_SELECT_THRESHOLD ||
      (best.score >= AUTO_SELECT_MIN_SCORE && (!second || best.score - second.score >= AUTO_SELECT_MARGIN));

    if (!confident) {
      return {
        ok: false,
        errorCode: "AMBIGUOUS_MATCH",
        message: `Best match "${best.text}" (${best.score.toFixed(2)}) below threshold for "${target}"`,
        candidates: candidates.slice(0, 3),
      };
    }

    // Step 4: scroll to best and click
    await callOn(cdp, objectId, SCROLL_FN, [((best.pos ?? 1) - 1) * rowHeight]);
    await sleep(200);
    const clicked = await callOn<{ clicked: boolean }>(cdp, objectId, CLICK_FN, [best.text.toLowerCase()]);

    if (!clicked?.clicked) {
      return { ok: false, errorCode: "VALUE_NOT_COMMITTED", message: `Found "${best.text}" but click failed` };
    }

    await sleep(300);
    const committed = await callOn<{ committed: boolean }>(cdp, objectId, VERIFY_FN, [best.text.toLowerCase()]);
    return {
      ok: committed?.committed !== false,
      selectedText: best.text,
      errorCode: committed?.committed === false ? "VALUE_NOT_COMMITTED" : undefined,
      message: committed?.committed === false ? `"${best.text}" not committed to field` : undefined,
    };
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Container resolution + page-side ops (run via callFunctionOn so `this` is the
// container element — works across shadow roots, no document.querySelector)
// ---------------------------------------------------------------------------

const CONTAINER_SELECTORS = [
  '[data-automation-id="activeListContainer"]',
  ".ReactVirtualized__List",
  '[role="listbox"][aria-setsize]',
  '[role="listbox"]',
];

/**
 * Resolve the open list container to an objectId. Tries light-DOM selectors
 * first; if none match (e.g. the container is inside a shadow root), falls back
 * to the AX snapshot — which spans shadow boundaries — to find the listbox.
 */
async function resolveContainer(cdp: CdpLike, listSelector: string | null): Promise<string | null> {
  const selectors = [listSelector, ...CONTAINER_SELECTORS].filter(Boolean) as string[];
  for (const s of selectors) {
    const objectId = await evalForObjectId(cdp, `document.querySelector(${JSON.stringify(s)})`);
    if (objectId) return objectId;
  }
  // Shadow-safe fallback: the AX tree sees the listbox even inside shadow DOM.
  const snap = await captureSnapshot(cdp).catch(() => null);
  const lb = snap?.elements.find((e) => e.role === "listbox");
  if (lb) {
    try {
      const r = await cdp.send<any>("DOM.resolveNode", { backendNodeId: lb.id });
      if (r?.object?.objectId) return r.object.objectId;
    } catch { /* fall through */ }
  }
  return null;
}

const OPTION_SEL = '[role="option"],[data-automation-id="menuItem"]';

const FIND_META_FN = `function() {
  const c = this;
  const mounted = c.querySelectorAll('${OPTION_SEL}').length;
  const firstOption = c.querySelector('${OPTION_SEL}');
  const sz = firstOption ? parseInt(firstOption.getAttribute('aria-setsize') || '0', 10) : 0;
  const sizeKnown = sz > 0;
  const totalRows = sizeKnown ? sz : mounted;
  let rowHeight = 32;
  if (firstOption) { const r = firstOption.getBoundingClientRect(); if (r.height > 4) rowHeight = Math.round(r.height); }
  return { rowHeight, totalRows, visibleCount: mounted, sizeKnown };
}`;

const SCROLL_FN = `function(top) {
  const c = this;
  const sc = c.querySelector('[class*="scroll"],[class*="List"]') || c;
  sc.scrollTop = top; c.scrollTop = top;
  return { scrolled: true };
}`;

const COLLECT_FN = `function() {
  const c = this;
  const rows = [];
  for (const opt of c.querySelectorAll('${OPTION_SEL}')) {
    const pos = parseInt(opt.getAttribute('aria-posinset') || '0', 10);
    const sub = opt.querySelector('[data-automation-id="promptOption"]');
    const label = (sub || opt).textContent.replace(/\\s+/g,' ').trim();
    if (label) rows.push({ pos, label });
  }
  return rows;
}`;

const CLICK_FN = `function(tl) {
  const c = this;
  for (const opt of c.querySelectorAll('${OPTION_SEL}')) {
    const sub = opt.querySelector('[data-automation-id="promptOption"]');
    const l = (sub || opt).textContent.replace(/\\s+/g,' ').trim().toLowerCase();
    if (l === tl || l.includes(tl) || tl.includes(l)) {
      opt.click();
      const radio = opt.querySelector('input[type="radio"]'); if (radio) radio.click();
      return { clicked: true };
    }
  }
  return { clicked: false };
}`;

const VERIFY_FN = `function(expected) {
  const c = this;
  const root = (c.closest && c.closest('[data-automation-id*="formField"],[data-automation-id*="Field"]')) || c.parentElement || c;
  for (const chip of root.querySelectorAll('[data-automation-id*="selected"],[class*="chip"],[aria-selected="true"]')) {
    const t = chip.textContent.replace(/\\s+/g,' ').trim().toLowerCase();
    if (t.includes(expected) || expected.includes(t)) return { committed: true };
  }
  for (const inp of root.querySelectorAll('input')) {
    if ((inp.value || '').toLowerCase().includes(expected)) return { committed: true };
  }
  return { committed: false };
}`;

// ---------------------------------------------------------------------------
// CDP helpers
// ---------------------------------------------------------------------------

/** Runtime.evaluate returning the matched node's objectId (or null). */
async function evalForObjectId(cdp: CdpLike, expression: string): Promise<string | null> {
  try {
    const res = await cdp.send<any>("Runtime.evaluate", { expression, returnByValue: false });
    if (res?.exceptionDetails) return null;
    return res?.result?.objectId ?? null;
  } catch {
    return null;
  }
}

/** Run a function with `this` = the resolved container element. */
async function callOn<T>(cdp: CdpLike, objectId: string, fn: string, args: unknown[] = []): Promise<T | null> {
  try {
    const res = await cdp.send<any>("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: fn,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
    });
    if (res?.exceptionDetails) return null;
    return (res?.result?.value ?? null) as T | null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
