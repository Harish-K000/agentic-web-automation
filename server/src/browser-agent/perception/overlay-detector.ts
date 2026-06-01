/**
 * Overlay Detector
 *
 * Detects modal / dialog / popover / portal / top-layer elements that are
 * visually on top of the page. When an overlay is active the background page
 * MUST NOT be treated as interactive — all actions should target only the
 * overlay's contents.
 *
 * Detection strategy (executed in the page via executeScript):
 *
 * 1. Check document.querySelectorAll for common overlay markers:
 *    - [role="dialog"], [role="alertdialog"]
 *    - [data-automation-id="taskOverlay"], [data-automation-id*="modal"]
 *    - [data-popper-placement], [data-behavior-click-outside-close]
 *    - elements with position:fixed/absolute and high z-index (≥100) that
 *      cover a significant fraction of the viewport
 *
 * 2. For each candidate, verify it is actually rendered and visible using
 *    getBoundingClientRect + getComputedStyle.
 *
 * 3. Run document.elementFromPoint(cx, cy) to find the topmost element at the
 *    viewport centre — if it lives inside a high-z overlay that element is the
 *    source of truth.
 *
 * The script returns a serializable OverlayInfo object.  The orchestrator uses
 * this to:
 *   - Suppress background click targets when hasOverlay === true
 *   - Report overlayTitle and overlayRef to the planner so it can DismissOverlay
 *     or target the overlay's own buttons (e.g. "Apply Manually").
 */

import type { ExecuteToolFn } from "../types.js";

export interface OverlayInfo {
  hasOverlay: boolean;
  overlayType?: "modal" | "dialog" | "popover" | "portal" | "top-layer";
  overlayTitle?: string;
  /** Raw inner text of the overlay (first 500 chars) — for planner context. */
  overlayText?: string;
  /** data-automation-id of the overlay root, if any. */
  overlayAutomationId?: string;
  /**
   * CSS selector for the overlay root element, usable as a scope for
   * DOM extraction.  Stamped with data-hanzi-overlay-id if no other stable
   * attribute exists.
   */
  overlaySelector?: string;
}

// ---------------------------------------------------------------------------
// Page-side script (stringified — runs via Runtime.evaluate)
// ---------------------------------------------------------------------------

const OVERLAY_FRACTION_THRESHOLD = 0.15;

const OVERLAY_DETECT_SCRIPT = `(() => {
  const VIEWPORT_FRACTION = 0.2; // overlay must cover ≥20% of vp area

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 2 && r.height > 2 &&
           s.visibility !== 'hidden' &&
           s.display !== 'none' &&
           s.opacity !== '0';
  }

  function coversViewport(el) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = el.getBoundingClientRect();
    const area = r.width * r.height;
    return area >= vw * vh * ${OVERLAY_FRACTION_THRESHOLD};
  }

  function zIndex(el) {
    return parseInt(getComputedStyle(el).zIndex || '0', 10) || 0;
  }

  function overlayTitle(el) {
    // Try common title patterns
    const h = el.querySelector('[role="heading"], h1, h2, h3, [data-automation-id="taskHeader"], [class*="title"], [class*="header"]');
    if (h) return h.textContent.replace(/\\s+/g, ' ').trim().slice(0, 120);
    return el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')
      ? (document.getElementById(el.getAttribute('aria-labelledby') || '') || el).textContent.trim().slice(0, 120)
      : '';
  }

  function overlayType(el) {
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'dialog' || role === 'alertdialog') return 'dialog';
    const aid = (el.getAttribute('data-automation-id') || '').toLowerCase();
    if (aid.includes('modal') || aid.includes('overlay') || aid.includes('taskoverlay')) return 'modal';
    if (el.getAttribute('data-popper-placement') || el.getAttribute('data-behavior-click-outside-close')) return 'popover';
    if (el.getAttribute('popover') !== null) return 'top-layer';
    return 'portal';
  }

  // Build a stable CSS selector for the overlay root element.
  // Preferred: data-automation-id, then role, then stamped data-hanzi-overlay-id.
  function buildOverlaySelector(el) {
    const aid = el.getAttribute('data-automation-id');
    if (aid) return '[data-automation-id="' + aid.replace(/"/g, '\\\\"') + '"]';
    const role = el.getAttribute('role');
    if (role === 'dialog' || role === 'alertdialog' || role === 'listbox' || role === 'menu') {
      // Use the overlay-id stamp to disambiguate multiple elements with same role
      if (!el.hasAttribute('data-hanzi-overlay-id')) {
        el.setAttribute('data-hanzi-overlay-id', String(Date.now()));
      }
      return '[data-hanzi-overlay-id="' + el.getAttribute('data-hanzi-overlay-id') + '"]';
    }
    if (el.getAttribute('data-popper-placement')) return '[data-popper-placement]';
    if (el.getAttribute('data-behavior-click-outside-close')) return '[data-behavior-click-outside-close]';
    // Fallback: stamp an id
    if (!el.hasAttribute('data-hanzi-overlay-id')) {
      el.setAttribute('data-hanzi-overlay-id', String(Date.now()));
    }
    return '[data-hanzi-overlay-id="' + el.getAttribute('data-hanzi-overlay-id') + '"]';
  }

  // 1. Explicit dialog/modal/popover roles — include Workday portals/poppers
  const dialogCandidates = [
    ...document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
    ...document.querySelectorAll('[data-automation-id*="taskOverlay"], [data-automation-id*="Modal"], [data-automation-id*="modal"]'),
    ...document.querySelectorAll('[popover]'),
    // Workday portals: portaled dropdowns, popper-placed menus, listboxes
    ...document.querySelectorAll('[data-popper-placement]'),
    ...document.querySelectorAll('[data-behavior-click-outside-close]'),
    ...document.querySelectorAll('[data-automation-id="activeListContainer"]'),
    // Open listboxes that cover a portion of the viewport
    ...document.querySelectorAll('[role="listbox"]'),
    ...document.querySelectorAll('[role="menu"]'),
  ];

  for (const el of dialogCandidates) {
    if (isVisible(el)) {
      return {
        hasOverlay: true,
        overlayType: overlayType(el),
        overlayTitle: overlayTitle(el),
        overlayText: el.innerText.replace(/\\s+/g, ' ').trim().slice(0, 500),
        overlayAutomationId: el.getAttribute('data-automation-id') || '',
        overlaySelector: buildOverlaySelector(el),
      };
    }
  }

  // 2. High-z fixed/absolute elements covering viewport
  const ALL_THRESHOLD_Z = 50;
  const allEls = document.querySelectorAll('*');
  let highestZ = 0;
  let highestEl = null;
  for (const el of allEls) {
    const s = getComputedStyle(el);
    if (s.position !== 'fixed' && s.position !== 'absolute') continue;
    const z = zIndex(el);
    if (z < ALL_THRESHOLD_Z) continue;
    if (!isVisible(el)) continue;
    if (!coversViewport(el)) continue;
    if (z > highestZ) {
      highestZ = z;
      highestEl = el;
    }
  }
  if (highestEl) {
    return {
      hasOverlay: true,
      overlayType: overlayType(highestEl),
      overlayTitle: overlayTitle(highestEl),
      overlayText: highestEl.innerText.replace(/\\s+/g, ' ').trim().slice(0, 500),
      overlayAutomationId: highestEl.getAttribute('data-automation-id') || '',
      overlaySelector: buildOverlaySelector(highestEl),
    };
  }

  // 3. Check element at viewport centre — if top element has very high z-index
  const cx = Math.round(window.innerWidth / 2);
  const cy = Math.round(window.innerHeight / 2);
  const topEl = document.elementFromPoint(cx, cy);
  if (topEl) {
    let node = topEl;
    while (node && node !== document.body) {
      const z = zIndex(node);
      if (z >= 1000) {
        return {
          hasOverlay: true,
          overlayType: 'portal',
          overlayTitle: overlayTitle(node),
          overlayText: node.innerText.replace(/\\s+/g, ' ').trim().slice(0, 500),
          overlayAutomationId: node.getAttribute('data-automation-id') || '',
          overlaySelector: buildOverlaySelector(node),
        };
      }
      node = node.parentElement;
    }
  }

  return { hasOverlay: false };
})()`;

// The threshold is interpolated directly into the template above.
const BUILT_SCRIPT = OVERLAY_DETECT_SCRIPT;

/** The overlay-detection page script as a plain string, exported for callers
 *  (e.g. playwright-snapshot) that run it directly via page.evaluate. */
export const OVERLAY_DETECT_SCRIPT_STR = BUILT_SCRIPT;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function detectOverlay(
  executeTool: ExecuteToolFn,
  tabId?: number
): Promise<OverlayInfo> {
  const result = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: BUILT_SCRIPT,
    ...(tabId !== undefined ? { tabId } : {}),
  });

  if (result.error) {
    // If overlay detection fails, assume no overlay rather than crashing.
    return { hasOverlay: false };
  }

  const raw = result.output;
  if (raw && typeof raw === "object" && "hasOverlay" in raw) {
    return raw as OverlayInfo;
  }
  // The extension sometimes wraps the return in {output: {...}}
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return { hasOverlay: false };
    }
  }
  return { hasOverlay: false };
}

/**
 * Dismiss the active overlay if possible (press Escape, click close button,
 * or click outside).  Returns true if the overlay was dismissed.
 */
export async function dismissOverlay(
  executeTool: ExecuteToolFn,
  tabId?: number
): Promise<boolean> {
  const DISMISS_SCRIPT = `(() => {
    // Try close button inside the overlay
    const closeBtn = document.querySelector(
      '[role="dialog"] [aria-label*="close" i], ' +
      '[role="dialog"] [aria-label*="dismiss" i], ' +
      '[data-automation-id*="close" i], ' +
      '[class*="close" i][class*="button" i]'
    );
    if (closeBtn) {
      closeBtn.click();
      return { dismissed: true, method: 'close-button' };
    }
    return { dismissed: false };
  })()`;

  const r = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: DISMISS_SCRIPT,
    ...(tabId !== undefined ? { tabId } : {}),
  });

  if (r.output?.dismissed) return true;

  // Fall back to Escape key
  await executeTool("computer", {
    action: "key",
    text: "Escape",
    ...(tabId !== undefined ? { tabId } : {}),
  });

  // Small wait then re-check
  await new Promise((res) => setTimeout(res, 500));
  const post = await detectOverlay(executeTool, tabId);
  return !post.hasOverlay;
}
