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
/** The overlay-detection page script as a plain string, exported for callers
 *  (e.g. playwright-snapshot) that run it directly via page.evaluate. */
export declare const OVERLAY_DETECT_SCRIPT_STR = "(() => {\n  const VIEWPORT_FRACTION = 0.2; // overlay must cover \u226520% of vp area\n\n  function isVisible(el) {\n    const r = el.getBoundingClientRect();\n    const s = getComputedStyle(el);\n    return r.width > 2 && r.height > 2 &&\n           s.visibility !== 'hidden' &&\n           s.display !== 'none' &&\n           s.opacity !== '0';\n  }\n\n  function coversViewport(el) {\n    const vw = window.innerWidth;\n    const vh = window.innerHeight;\n    const r = el.getBoundingClientRect();\n    const area = r.width * r.height;\n    return area >= vw * vh * 0.15;\n  }\n\n  function zIndex(el) {\n    return parseInt(getComputedStyle(el).zIndex || '0', 10) || 0;\n  }\n\n  function overlayTitle(el) {\n    // Try common title patterns\n    const h = el.querySelector('[role=\"heading\"], h1, h2, h3, [data-automation-id=\"taskHeader\"], [class*=\"title\"], [class*=\"header\"]');\n    if (h) return h.textContent.replace(/\\s+/g, ' ').trim().slice(0, 120);\n    return el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')\n      ? (document.getElementById(el.getAttribute('aria-labelledby') || '') || el).textContent.trim().slice(0, 120)\n      : '';\n  }\n\n  function overlayType(el) {\n    const role = (el.getAttribute('role') || '').toLowerCase();\n    if (role === 'dialog' || role === 'alertdialog') return 'dialog';\n    const aid = (el.getAttribute('data-automation-id') || '').toLowerCase();\n    if (aid.includes('modal') || aid.includes('overlay') || aid.includes('taskoverlay')) return 'modal';\n    if (el.getAttribute('data-popper-placement') || el.getAttribute('data-behavior-click-outside-close')) return 'popover';\n    if (el.getAttribute('popover') !== null) return 'top-layer';\n    return 'portal';\n  }\n\n  // Build a stable CSS selector for the overlay root element.\n  // Preferred: data-automation-id, then role, then stamped data-hanzi-overlay-id.\n  function buildOverlaySelector(el) {\n    const aid = el.getAttribute('data-automation-id');\n    if (aid) return '[data-automation-id=\"' + aid.replace(/\"/g, '\\\\\"') + '\"]';\n    const role = el.getAttribute('role');\n    if (role === 'dialog' || role === 'alertdialog' || role === 'listbox' || role === 'menu') {\n      // Use the overlay-id stamp to disambiguate multiple elements with same role\n      if (!el.hasAttribute('data-hanzi-overlay-id')) {\n        el.setAttribute('data-hanzi-overlay-id', String(Date.now()));\n      }\n      return '[data-hanzi-overlay-id=\"' + el.getAttribute('data-hanzi-overlay-id') + '\"]';\n    }\n    if (el.getAttribute('data-popper-placement')) return '[data-popper-placement]';\n    if (el.getAttribute('data-behavior-click-outside-close')) return '[data-behavior-click-outside-close]';\n    // Fallback: stamp an id\n    if (!el.hasAttribute('data-hanzi-overlay-id')) {\n      el.setAttribute('data-hanzi-overlay-id', String(Date.now()));\n    }\n    return '[data-hanzi-overlay-id=\"' + el.getAttribute('data-hanzi-overlay-id') + '\"]';\n  }\n\n  // 1. Explicit dialog/modal/popover roles \u2014 include Workday portals/poppers\n  const dialogCandidates = [\n    ...document.querySelectorAll('[role=\"dialog\"], [role=\"alertdialog\"]'),\n    ...document.querySelectorAll('[data-automation-id*=\"taskOverlay\"], [data-automation-id*=\"Modal\"], [data-automation-id*=\"modal\"]'),\n    ...document.querySelectorAll('[popover]'),\n    // Workday portals: portaled dropdowns, popper-placed menus, listboxes\n    ...document.querySelectorAll('[data-popper-placement]'),\n    ...document.querySelectorAll('[data-behavior-click-outside-close]'),\n    ...document.querySelectorAll('[data-automation-id=\"activeListContainer\"]'),\n    // Open listboxes that cover a portion of the viewport\n    ...document.querySelectorAll('[role=\"listbox\"]'),\n    ...document.querySelectorAll('[role=\"menu\"]'),\n  ];\n\n  for (const el of dialogCandidates) {\n    if (isVisible(el)) {\n      return {\n        hasOverlay: true,\n        overlayType: overlayType(el),\n        overlayTitle: overlayTitle(el),\n        overlayText: el.innerText.replace(/\\s+/g, ' ').trim().slice(0, 500),\n        overlayAutomationId: el.getAttribute('data-automation-id') || '',\n        overlaySelector: buildOverlaySelector(el),\n      };\n    }\n  }\n\n  // 2. High-z fixed/absolute elements covering viewport\n  const ALL_THRESHOLD_Z = 50;\n  const allEls = document.querySelectorAll('*');\n  let highestZ = 0;\n  let highestEl = null;\n  for (const el of allEls) {\n    const s = getComputedStyle(el);\n    if (s.position !== 'fixed' && s.position !== 'absolute') continue;\n    const z = zIndex(el);\n    if (z < ALL_THRESHOLD_Z) continue;\n    if (!isVisible(el)) continue;\n    if (!coversViewport(el)) continue;\n    if (z > highestZ) {\n      highestZ = z;\n      highestEl = el;\n    }\n  }\n  if (highestEl) {\n    return {\n      hasOverlay: true,\n      overlayType: overlayType(highestEl),\n      overlayTitle: overlayTitle(highestEl),\n      overlayText: highestEl.innerText.replace(/\\s+/g, ' ').trim().slice(0, 500),\n      overlayAutomationId: highestEl.getAttribute('data-automation-id') || '',\n      overlaySelector: buildOverlaySelector(highestEl),\n    };\n  }\n\n  // 3. Check element at viewport centre \u2014 if top element has very high z-index\n  const cx = Math.round(window.innerWidth / 2);\n  const cy = Math.round(window.innerHeight / 2);\n  const topEl = document.elementFromPoint(cx, cy);\n  if (topEl) {\n    let node = topEl;\n    while (node && node !== document.body) {\n      const z = zIndex(node);\n      if (z >= 1000) {\n        return {\n          hasOverlay: true,\n          overlayType: 'portal',\n          overlayTitle: overlayTitle(node),\n          overlayText: node.innerText.replace(/\\s+/g, ' ').trim().slice(0, 500),\n          overlayAutomationId: node.getAttribute('data-automation-id') || '',\n          overlaySelector: buildOverlaySelector(node),\n        };\n      }\n      node = node.parentElement;\n    }\n  }\n\n  return { hasOverlay: false };\n})()";
export declare function detectOverlay(executeTool: ExecuteToolFn, tabId?: number): Promise<OverlayInfo>;
/**
 * Dismiss the active overlay if possible (press Escape, click close button,
 * or click outside).  Returns true if the overlay was dismissed.
 */
export declare function dismissOverlay(executeTool: ExecuteToolFn, tabId?: number): Promise<boolean>;
