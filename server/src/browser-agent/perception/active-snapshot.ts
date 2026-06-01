/**
 * Active Snapshot
 *
 * Replaces the model-facing `read_page` tool.  Instead of dumping raw DOM text
 * to the LLM it:
 *
 * 1. Runs a javascript_tool extraction in the page (optionally scoped to the
 *    overlay root) to collect FieldNode / ButtonNode arrays as structured JSON.
 * 2. Runs overlay detection.  If an overlay is active, extraction is re-run
 *    scoped to the overlay root so background elements are SUPPRESSED.
 * 3. Returns an ActiveLayer object used by the orchestrator to plan actions.
 *
 * Refs use CSS attribute selectors like `[data-hanzi-id="5"]` which
 * element-resolver.js resolves via Runtime.evaluate.  They are stable within a
 * page load and survive minor DOM mutations.
 */

import type {
  ExecuteToolFn,
  ActiveLayer,
  FieldNode,
  ButtonNode,
  Platform,
} from "../types.js";
import { detectOverlay, type OverlayInfo } from "./overlay-detector.js";
import { detectPlatform } from "../adapters/platform-detect.js";

// ---------------------------------------------------------------------------
// Page-side DOM extraction script
// ---------------------------------------------------------------------------

/**
 * Build the JS snippet that runs in the page and returns structured data.
 *
 * Shadow DOM: uses chrome.dom.openOrClosedShadowRoot() when available
 * (Chrome extension context) so closed shadow roots are also traversed.
 * Falls back to element.shadowRoot for open shadows in non-extension pages.
 *
 * @param rootSel  CSS selector for the extraction root (null = full document)
 */
function buildExtractionScript(rootSel: string | null): string {
  const rootExpr = rootSel ? JSON.stringify(rootSel) : "null";

  return `(() => {
    const rootSel = ${rootExpr};
    const root = rootSel ? document.querySelector(rootSel) : document;
    if (!root) return { error: 'root not found: ' + rootSel };

    // Stamp data-hanzi-id on elements we haven't seen before
    window.__hanziNextId = window.__hanziNextId || 0;
    function stamp(el) {
      if (!el.hasAttribute('data-hanzi-id')) {
        el.setAttribute('data-hanzi-id', String(++window.__hanziNextId));
      }
      return '[data-hanzi-id="' + el.getAttribute('data-hanzi-id') + '"]';
    }

    function isVisible(el) {
      try {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 &&
          s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
      } catch { return false; }
    }

    function getLabel(el) {
      const al = el.getAttribute('aria-label');
      if (al) return al.trim();
      const alb = el.getAttribute('aria-labelledby');
      if (alb) {
        const t = alb.split(/\\s+/).map(id => (document.getElementById(id) || {}).textContent || '').join(' ').trim();
        if (t) return t;
      }
      if (el.id) {
        try {
          const lab = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (lab) return lab.textContent.trim();
        } catch {}
      }
      let node = el.parentElement;
      for (let i = 0; i < 8 && node; i++, node = node.parentElement) {
        const ffl = node.querySelector && node.querySelector('[data-automation-id="formFieldLabel"]');
        if (ffl) return ffl.textContent.trim();
        const lab = node.querySelector && node.querySelector(':scope > label, legend');
        if (lab) return lab.textContent.trim();
      }
      return el.getAttribute('placeholder') || el.getAttribute('name') ||
             el.getAttribute('data-automation-id') || '';
    }

    function getFieldType(el) {
      const role = el.getAttribute('role');
      if (role) return role;
      const tag = el.tagName.toLowerCase();
      if (tag === 'input') return el.getAttribute('type') || 'text';
      return tag;
    }

    // ── Shadow DOM piercing ───────────────────────────────────────────────
    // Returns a shadow root for an element using the Chrome extension API
    // (works for closed shadows too) or the standard .shadowRoot property.
    function getShadowRoot(el) {
      try {
        if (typeof chrome !== 'undefined' && chrome.dom && chrome.dom.openOrClosedShadowRoot) {
          return chrome.dom.openOrClosedShadowRoot(el);
        }
      } catch {}
      return el.shadowRoot || null;
    }

    // Collect all elements matching a selector across light DOM + shadow DOM
    // rooted at 'scope'. Depth-limited to avoid infinite recursion.
    function queryShadow(scope, selector, results, depth) {
      if (depth > 6) return;
      try {
        for (const el of (scope.querySelectorAll ? scope.querySelectorAll(selector) : [])) {
          results.push(el);
        }
      } catch {}
      // Walk into shadow roots of every element in the subtree
      try {
        for (const el of (scope.querySelectorAll ? scope.querySelectorAll('*') : [])) {
          const sr = getShadowRoot(el);
          if (sr) queryShadow(sr, selector, results, depth + 1);
        }
      } catch {}
    }

    const fields = [];
    const buttons = [];
    const seen = new WeakSet();

    // ── Field extraction (light DOM + shadow DOM) ─────────────────────────
    const FIELD_SEL = [
      'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image])',
      'textarea',
      'select',
      '[role="combobox"]',
      '[role="spinbutton"]',
      '[role="slider"]',
      '[contenteditable="true"]',
      '[data-automation-id*="dateWidget"]',
      '[data-automation-id*="select"]:not(button)',
      '[data-automation-id*="prompt"]:not(button)',
    ].join(',');

    const fieldEls = [];
    queryShadow(root, FIELD_SEL, fieldEls, 0);

    for (const el of fieldEls) {
      if (seen.has(el) || !isVisible(el)) continue;
      seen.add(el);
      const ref = stamp(el);
      const label = getLabel(el);
      const type = getFieldType(el);
      const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
      const value = el.value || el.getAttribute('aria-valuenow') || '';
      const disabled = el.disabled || el.getAttribute('aria-disabled') === 'true';
      const automationId = el.getAttribute('data-automation-id') || '';
      const isVirtualized = !!el.closest('[class*="ReactVirtualized"], [data-automation-id*="activeList"]');
      fields.push({ ref, label, type, required, value: String(value), disabled: !!disabled, automationId, isVirtualized });
    }

    // ── Radio / checkbox buttons used as fields ───────────────────────────
    const radioEls = [];
    queryShadow(root, '[role="radio"],[role="checkbox"]', radioEls, 0);
    for (const el of radioEls) {
      if (seen.has(el) || !isVisible(el)) continue;
      seen.add(el);
      const ref = stamp(el);
      const label = getLabel(el) || el.textContent?.replace(/\\s+/g,' ').trim() || '';
      const role = el.getAttribute('role');
      const checked = el.getAttribute('aria-checked') === 'true';
      const required = el.getAttribute('aria-required') === 'true';
      fields.push({ ref, label, type: role, required, value: checked ? 'true' : '', disabled: false, automationId: el.getAttribute('data-automation-id') || '', isVirtualized: false });
    }

    // ── Button extraction (light DOM + shadow DOM) ─────────────────────────
    const BTN_SEL = [
      'button',
      '[role="button"]',
      'input[type="submit"]',
      'input[type="button"]',
      'a[href]',
    ].join(',');

    const btnEls = [];
    queryShadow(root, BTN_SEL, btnEls, 0);
    for (const el of btnEls) {
      if (seen.has(el) || !isVisible(el)) continue;
      seen.add(el);
      const label = el.getAttribute('aria-label') ||
                    el.textContent?.replace(/\\s+/g,' ').trim() ||
                    el.getAttribute('value') || '';
      if (!label) continue;
      const ref = stamp(el);
      buttons.push({ ref, label, type: el.tagName.toLowerCase() });
    }

    // ── Page metadata ─────────────────────────────────────────────────────
    const url = location.href;
    const title = document.title || '';

    const headingEl = (root !== document ? root : document).querySelector &&
      (root !== document ? root : document).querySelector('h1,h2,h3,[data-automation-id*="header"],[data-automation-id*="title"]');
    const stepTitle = headingEl ? headingEl.textContent.replace(/\\s+/g,' ').trim() : '';

    const bodyText = document.body ? document.body.textContent : '';
    const stepM = bodyText.match(/step\\s+(\\d+)\\s+(?:of|\\/?)\\s*(\\d+)/i);
    const stepNumber = stepM ? parseInt(stepM[1], 10) : undefined;
    const totalSteps = stepM ? parseInt(stepM[2], 10) : undefined;

    return { url, title, fields, buttons, stepTitle: stepTitle || undefined, stepNumber, totalSteps };
  })()`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function buildActiveSnapshot(
  executeTool: ExecuteToolFn,
  tabId?: number,
  rootSel?: string
): Promise<ActiveLayer> {
  const tabArgs = tabId !== undefined ? { tabId } : {};

  // Step 1: overlay detection (always against the full page)
  const overlayInfo: OverlayInfo = await detectOverlay(executeTool, tabId);

  // Step 2: determine the extraction root
  // When an overlay is active and we know its CSS selector, scope to it.
  const effectiveRoot = overlayInfo.hasOverlay && overlayInfo.overlaySelector
    ? overlayInfo.overlaySelector
    : (rootSel ?? null);

  // Step 3: structured DOM extraction
  const extractResult = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: buildExtractionScript(effectiveRoot),
    ...tabArgs,
  });

  const extracted: any = extractResult.success ? (extractResult.output ?? {}) : {};
  if (extracted.error) {
    console.warn("[ActiveSnapshot] extraction error:", extracted.error);
  }

  const url: string = extracted.url ?? "";
  const title: string = extracted.title ?? "";
  const rawFields: any[] = Array.isArray(extracted.fields) ? extracted.fields : [];
  const rawButtons: any[] = Array.isArray(extracted.buttons) ? extracted.buttons : [];
  const stepTitle: string | undefined = extracted.stepTitle;
  const stepNumber: number | undefined = extracted.stepNumber;
  const totalSteps: number | undefined = extracted.totalSteps;

  // Step 4: build FieldNode / ButtonNode arrays
  const fields: FieldNode[] = rawFields.map((f: any) => ({
    ref: String(f.ref ?? ""),
    label: String(f.label ?? ""),
    type: String(f.type ?? "text"),
    required: Boolean(f.required),
    value: String(f.value ?? ""),
    selected: [],
    disabled: Boolean(f.disabled),
    isVirtualized: Boolean(f.isVirtualized),
    automationId: f.automationId ?? undefined,
  }));

  let submitButton: ButtonNode | undefined;
  const buttons: ButtonNode[] = rawButtons.map((b: any) => {
    const bn: ButtonNode = {
      ref: String(b.ref ?? ""),
      label: String(b.label ?? ""),
      type: b.type,
    };
    if (isSubmitButton(bn.label)) {
      bn.isPrimary = true;
      if (!submitButton) submitButton = bn;
    }
    return bn;
  });

  // Step 5: counts
  const requiredFields = fields.filter((f) => f.required);
  const requiredMissing = requiredFields.filter((f) => !fieldIsFilled(f)).length;
  const requiredFilled = requiredFields.length - requiredMissing;

  // Step 6: fingerprint from field labels (stable across DOM churn)
  const fingerprint = djb2(
    fields.map((f) => `${f.label}:${f.type}`).join("|") || url
  );

  const platform: Platform = detectPlatform(url, "");

  return {
    url,
    title,
    fingerprint,
    platform,
    hasOverlay: overlayInfo.hasOverlay,
    overlayType: overlayInfo.overlayType,
    overlayTitle: overlayInfo.overlayTitle,
    fields,
    buttons,
    stepTitle,
    stepNumber,
    totalSteps,
    requiredMissing,
    requiredFilled,
    submitButton,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isSubmitButton(label: string): boolean {
  return /save and continue|save & continue|next step|submit|apply now|continue|next/i.test(label);
}

function fieldIsFilled(f: FieldNode): boolean {
  if (f.type === "checkbox" || f.type === "radio") return f.value === "true" || f.value === "checked";
  if (f.selected.length > 0) return true;
  return !!f.value && f.value.trim().length > 0;
}

function djb2(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${s.length}:${(h >>> 0).toString(16)}`;
}
