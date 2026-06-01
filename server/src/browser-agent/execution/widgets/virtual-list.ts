/**
 * Virtual List Scanner
 *
 * Handles ReactVirtualized (and similar) option lists where only a window of
 * rows is mounted in the DOM at any time.  The scanner:
 *
 * 1. Detects the virtualized list container.
 * 2. Reads total size from aria-setsize on any visible option row.
 * 3. Calculates row height from the bounding box of a visible row.
 * 4. Scrolls by index — `listEl.scrollTop = (pos - 1) * rowHeight` — instead
 *    of using wheel events which mount/unmount rows unpredictably.
 * 5. For each scroll window, collects {pos, total, label} from visible rows
 *    and ranks them against the target.
 * 6. When the best candidate is found (score ≥ threshold) or all rows are
 *    scanned, scrolls back to the best-candidate position, waits for it to
 *    mount, and clicks it.
 *
 * The LLM never receives the partial window contents — the scanner returns
 * either a selected-value confirmation or a structured failure.
 *
 * Detection signals:
 *   - .ReactVirtualized__List
 *   - [role="listbox"] with aria-setsize > visible-rows
 *   - inner container with unusually large height vs. scrollable parent
 *   - data-automation-id="activeListContainer" (Workday)
 */

import type { ExecuteToolFn, FuzzyCandidate, BlockerInfo } from "../../types.js";
import { scoreOptionMatch } from "../../util/fuzzy.js";

export interface VirtualListSelectResult {
  ok: boolean;
  selectedText?: string;
  blocker?: BlockerInfo;
}

const AUTO_SELECT_THRESHOLD = 0.82;
const AUTO_SELECT_MARGIN = 0.12;
const MAX_SCROLL_ITERATIONS = 60;
const SCROLL_SETTLE_MS = 80;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Select an option from a ReactVirtualized (or any aria-setsize) list.
 *
 * @param executeTool    Low-level execution bridge
 * @param listSelector   CSS selector for the virtualized list container (or
 *                       null to auto-detect inside an open Workday popup)
 * @param target         The desired option label
 * @param tabId
 * @param ownerSelector  Optional CSS selector that identifies the field that
 *                       owns this list — used to scope value-commit verification
 *                       so we don't accidentally confirm the wrong field.
 */
export async function selectFromVirtualList(
  executeTool: ExecuteToolFn,
  listSelector: string | null,
  target: string,
  tabId?: number,
  ownerSelector?: string
): Promise<VirtualListSelectResult> {
  const tabArgs = tabId !== undefined ? { tabId } : {};

  // ── Step 1: find the list container ──────────────────────────────────────
  const containerResult = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: buildFindContainerScript(listSelector),
    ...tabArgs,
  });

  if (containerResult.error || !containerResult.output?.found) {
    return {
      ok: false,
      blocker: {
        errorCode: "VIRTUAL_OPTION_NOT_FOUND",
        message: `Could not locate a virtualized list container${listSelector ? ` matching "${listSelector}"` : ""}.`,
      },
    };
  }

  const { containerId, rowHeight, totalRows, visibleCount } =
    containerResult.output as {
      containerId: string;
      rowHeight: number;
      totalRows: number;
      visibleCount: number;
    };

  if (totalRows === 0) {
    return {
      ok: false,
      blocker: {
        errorCode: "VIRTUAL_OPTION_NOT_FOUND",
        message: "Virtualized list has aria-setsize=0 — list may not be open.",
      },
    };
  }

  // ── Step 2: scan all rows, collect candidates ─────────────────────────────
  const seenOptions = new Map<number, string>(); // pos → label
  const windowSize = Math.max(visibleCount, 8);

  for (let iter = 0; iter < MAX_SCROLL_ITERATIONS; iter++) {
    const scrollPos = iter * Math.floor(windowSize * 0.7); // 70% overlap
    if (scrollPos > totalRows) break;

    // Scroll to this position
    const scrollResult = await executeTool("javascript_tool", {
      action: "javascript_exec",
      text: buildScrollScript(containerId, scrollPos, rowHeight),
      ...tabArgs,
    });

    if (scrollResult.error) break;

    // Settle
    await sleep(SCROLL_SETTLE_MS);

    // Collect visible rows
    const rowsResult = await executeTool("javascript_tool", {
      action: "javascript_exec",
      text: buildCollectRowsScript(containerId),
      ...tabArgs,
    });

    if (rowsResult.error || !Array.isArray(rowsResult.output)) continue;

    let newRows = 0;
    for (const row of rowsResult.output as Array<{ pos: number; label: string }>) {
      if (row.pos && row.label && !seenOptions.has(row.pos)) {
        seenOptions.set(row.pos, row.label);
        newRows++;
      }
    }

    // Early exit if we've seen everything
    if (seenOptions.size >= totalRows) break;

    // Check if we stalled (no new rows)
    if (newRows === 0 && iter > 3) break;
  }

  // ── Step 3: rank candidates ───────────────────────────────────────────────
  const candidates: FuzzyCandidate[] = [];
  for (const [pos, label] of seenOptions) {
    const score = scoreOptionMatch(target, label);
    if (score > 0) candidates.push({ text: label, score, pos });
  }
  candidates.sort((a, b) => b.score - a.score);

  if (candidates.length === 0) {
    return {
      ok: false,
      blocker: {
        errorCode: "VIRTUAL_OPTION_NOT_FOUND",
        message: `No option matching "${target}" found after scanning ${seenOptions.size} of ${totalRows} rows.`,
        candidates: [],
      },
    };
  }

  const best = candidates[0];
  const second = candidates[1];

  // Auto-select threshold
  if (
    best.score < AUTO_SELECT_THRESHOLD &&
    !(
      best.score >= 0.62 &&
      second &&
      best.score - second.score >= AUTO_SELECT_MARGIN
    )
  ) {
    return {
      ok: false,
      blocker: {
        errorCode: "AMBIGUOUS_MATCH",
        message: `Best match "${best.text}" (score ${best.score.toFixed(2)}) is below confidence threshold for target "${target}".`,
        field: target,
        candidates: candidates.slice(0, 3),
      },
    };
  }

  // ── Step 4: scroll to best row and click ──────────────────────────────────
  const targetPos = best.pos!;

  // Scroll back to the target row
  await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: buildScrollScript(containerId, targetPos - 1, rowHeight),
    ...tabArgs,
  });
  await sleep(200);

  // Find and click the row
  const clickResult = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: buildClickRowScript(containerId, best.text),
    ...tabArgs,
  });

  if (clickResult.error || !clickResult.output?.clicked) {
    return {
      ok: false,
      blocker: {
        errorCode: "VALUE_NOT_COMMITTED",
        message: `Found "${best.text}" at row ${targetPos} but could not click it: ${clickResult.error ?? "row not mounted after scroll"}.`,
        candidates: candidates.slice(0, 3),
      },
    };
  }

  // ── Step 5: verify committed (scoped to owning field if known) ───────────
  await sleep(300);
  const verifyResult = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: buildVerifyScript(best.text, ownerSelector, containerId),
    ...tabArgs,
  });

  const committed =
    !verifyResult.error && verifyResult.output?.committed === true;

  return {
    ok: committed,
    selectedText: best.text,
    blocker: committed
      ? undefined
      : {
          errorCode: "VALUE_NOT_COMMITTED",
          message: `Clicked "${best.text}" but the field did not commit the value.`,
        },
  };
}

// ---------------------------------------------------------------------------
// Page-side scripts
// ---------------------------------------------------------------------------

function buildFindContainerScript(selector: string | null): string {
  const selectorLiteral = selector ? JSON.stringify(selector) : "null";
  return `(() => {
    const sel = ${selectorLiteral};

    // Priority selectors for Workday and ReactVirtualized
    const SELECTORS = [
      sel,
      '[data-automation-id="activeListContainer"]',
      '.ReactVirtualized__List',
      '[role="listbox"][aria-setsize]',
      '[role="listbox"]',
    ].filter(Boolean);

    let container = null;
    for (const s of SELECTORS) {
      try {
        const el = document.querySelector(s);
        if (el) { container = el; break; }
      } catch {}
    }

    if (!container) return { found: false };

    // Assign a temp id for later scripts
    const containerId = '__vl_' + Math.random().toString(36).slice(2);
    container.__vlId = containerId;
    window.__vlContainers = window.__vlContainers || {};
    window.__vlContainers[containerId] = container;

    // Get total rows from aria-setsize on a visible option
    let totalRows = 0;
    const firstOption = container.querySelector('[role="option"], [data-automation-id="menuItem"]');
    if (firstOption) {
      const sz = parseInt(firstOption.getAttribute('aria-setsize') || '0', 10);
      totalRows = sz > 0 ? sz : container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]').length;
    }
    if (totalRows === 0) {
      totalRows = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]').length;
    }

    // Estimate row height
    let rowHeight = 32;
    if (firstOption) {
      const r = firstOption.getBoundingClientRect();
      if (r.height > 4) rowHeight = Math.round(r.height);
    }

    // Count currently visible options
    const visibleCount = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]').length;

    return { found: true, containerId, rowHeight, totalRows, visibleCount };
  })()`;
}

function buildScrollScript(
  containerId: string,
  pos: number,
  rowHeight: number
): string {
  return `(() => {
    const container = (window.__vlContainers || {})['${containerId}'];
    if (!container) return { error: 'container not found' };
    const scrollTop = Math.max(0, ${pos} * ${rowHeight});
    // Workday uses an inner scroller inside activeListContainer
    const scroller = container.querySelector('[class*="scroll"], [class*="List"]') || container;
    scroller.scrollTop = scrollTop;
    container.scrollTop = scrollTop;
    return { scrolled: true, scrollTop };
  })()`;
}

function buildCollectRowsScript(containerId: string): string {
  return `(() => {
    const container = (window.__vlContainers || {})['${containerId}'];
    if (!container) return [];
    const rows = [];
    const options = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]');
    for (const opt of options) {
      const posStr = opt.getAttribute('aria-posinset');
      const pos = posStr ? parseInt(posStr, 10) : null;
      // Get label text (prefer promptOption text)
      const promptOpt = opt.querySelector('[data-automation-id="promptOption"]');
      const label = (promptOpt || opt).textContent.replace(/\\s+/g, ' ').trim();
      if (label) rows.push({ pos, label });
    }
    return rows;
  })()`;
}

function buildClickRowScript(containerId: string, targetLabel: string): string {
  const tl = JSON.stringify(targetLabel.toLowerCase());
  return `(() => {
    const container = (window.__vlContainers || {})['${containerId}'];
    if (!container) return { clicked: false, error: 'no container' };
    const options = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]');
    for (const opt of options) {
      const promptOpt = opt.querySelector('[data-automation-id="promptOption"]');
      const label = (promptOpt || opt).textContent.replace(/\\s+/g, ' ').trim().toLowerCase();
      if (label === ${tl} || label.includes(${tl}) || ${tl}.includes(label)) {
        opt.click();
        // Also try clicking the radio button inside
        const radio = opt.querySelector('input[type="radio"]');
        if (radio) radio.click();
        return { clicked: true, label: (promptOpt || opt).textContent.trim() };
      }
    }
    return { clicked: false, available: Array.from(options).map(o => o.textContent.trim().slice(0, 40)) };
  })()`;
}

/**
 * Verify that the option was committed to the owning field.
 * Scoped to the ownerSelector (nearest Workday field wrapper) when provided;
 * falls back to checking the list container's closest ancestor field, then
 * global chip search.
 */
function buildVerifyScript(
  expectedLabel: string,
  ownerSelector?: string,
  containerId?: string
): string {
  const el = JSON.stringify(expectedLabel.toLowerCase());
  const ownerSel = ownerSelector ? JSON.stringify(ownerSelector) : "null";
  const cid = containerId ? JSON.stringify(containerId) : "null";

  return `(() => {
    const expected = ${el};

    function checkScope(scope) {
      if (!scope) return false;
      // Chips or selected pills
      const chips = scope.querySelectorAll(
        '[data-automation-id*="selected"], [class*="chip"], [class*="tag"], [aria-selected="true"]'
      );
      for (const chip of chips) {
        const t = chip.textContent.replace(/\\s+/g, ' ').trim().toLowerCase();
        if (t.includes(expected) || expected.includes(t)) return true;
      }
      // Input value
      for (const inp of scope.querySelectorAll('input[data-uxi-widget-type="selectinput"], input')) {
        if ((inp.value || '').toLowerCase().includes(expected)) return true;
      }
      return false;
    }

    // 1. Scope to the owner element if we have one
    const ownerSel = ${ownerSel};
    if (ownerSel) {
      const owner = document.querySelector(ownerSel);
      if (owner && checkScope(owner)) return { committed: true };
    }

    // 2. Scope to the container's closest Workday field ancestor
    const cid = ${cid};
    if (cid) {
      const container = (window.__vlContainers || {})[cid];
      if (container) {
        const fieldRoot = container.closest(
          '[data-automation-id*="formField"], [data-automation-id*="Field"], .gwt-Label'
        ) || container.parentElement;
        if (fieldRoot && checkScope(fieldRoot)) return { committed: true };
      }
    }

    // 3. Global fallback (less precise, better than nothing)
    if (checkScope(document)) return { committed: true };

    return { committed: false };
  })()`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
