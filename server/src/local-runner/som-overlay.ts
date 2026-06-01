/**
 * Set-of-Mark (SoM) overlay
 *
 * Highlights the VISIBLE interactive elements in the current viewport with
 * numbered boxes (data-ai-mark="N"), takes a screenshot, and returns structured
 * metadata for each mark. Used ONLY by the SoM repair path when deterministic
 * perception/action fails — never on the normal recipe-replay happy path.
 *
 * The browser-side collection + overlay is a stringified script (consistent with
 * overlay-detector). `isMarkable` mirrors the same rule set as a pure, testable
 * helper. Cleanup is idempotent and MUST run even if a screenshot/LLM call fails.
 */

import type { Page } from "playwright-core";

export interface SomMark {
  id: number;
  tag: string;
  role: string;
  text?: string;
  ariaLabel?: string;
  placeholder?: string;
  automationId?: string;
  nearestLabel?: string;
  box: { x: number; y: number; width: number; height: number };
  /** Deterministic selector for execution — only the temporary mark attribute. */
  ref: string;
}

export interface SetOfMarks {
  marks: SomMark[];
  screenshotBase64?: string;
}

// ---------------------------------------------------------------------------
// Pure markability rule (mirrors the in-page filter; unit-testable)
// ---------------------------------------------------------------------------

export interface ElementMeta {
  /** Matched one of the interactive selectors. */
  interactive: boolean;
  visible: boolean;
  disabled: boolean;
  width: number;
  height: number;
  inViewport: boolean;
  covered: boolean;
}

/** Decide whether an element qualifies as a SoM mark. Pure. */
export function isMarkable(m: ElementMeta): boolean {
  return (
    m.interactive &&
    m.visible &&
    !m.disabled &&
    m.width > 2 &&
    m.height > 2 &&
    m.inViewport &&
    !m.covered
  );
}

const OVERLAY_ROOT_ID = "__hanzi_som_overlay";

// ---------------------------------------------------------------------------
// In-page scripts
// ---------------------------------------------------------------------------

const COLLECT_SCRIPT = `(() => {
  const SEL = [
    'button','input','textarea','select','a[href]',
    '[role="button"]','[role="option"]','[role="combobox"]','[role="textbox"]',
    '[contenteditable="true"]','[data-automation-id]','[aria-label]','[tabindex]'
  ].join(',');
  const vw = window.innerWidth, vh = window.innerHeight;
  function visible(el){
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    if (r.width <= 2 || r.height <= 2) return false;
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity || '1') === 0) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) return false;
    return true;
  }
  function isDisabled(el){ return el.disabled === true || el.getAttribute('aria-disabled') === 'true'; }
  function covered(el){
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const top = document.elementFromPoint(cx, cy);
    if (!top) return false;
    return !(el === top || el.contains(top) || top.contains(el));
  }
  function nearestLabel(el){
    const al = el.getAttribute('aria-label'); if (al) return al.trim();
    if (el.id) { try { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) return (l.textContent||'').trim(); } catch {} }
    const p = el.closest('label'); if (p) return (p.textContent||'').trim();
    return '';
  }
  const seen = new Set();
  const marks = [];
  let n = 0;
  for (const el of document.querySelectorAll(SEL)) {
    if (seen.has(el)) continue;
    if (!visible(el) || isDisabled(el) || covered(el)) continue;
    seen.add(el);
    n++;
    el.setAttribute('data-ai-mark', String(n));
    const r = el.getBoundingClientRect();
    marks.push({
      id: n,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      text: ((el.innerText || el.textContent || '') + '').replace(/\\s+/g, ' ').trim().slice(0, 80),
      ariaLabel: el.getAttribute('aria-label') || '',
      placeholder: el.getAttribute('placeholder') || '',
      automationId: el.getAttribute('data-automation-id') || '',
      nearestLabel: nearestLabel(el),
      box: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      ref: '[data-ai-mark="' + n + '"]'
    });
  }
  // Draw overlay.
  const existing = document.getElementById('${OVERLAY_ROOT_ID}');
  if (existing) existing.remove();
  const root = document.createElement('div');
  root.id = '${OVERLAY_ROOT_ID}';
  root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  for (const m of marks) {
    const b = document.createElement('div');
    b.style.cssText = 'position:fixed;border:2px solid #e11;background:rgba(255,0,0,0.06);box-sizing:border-box;left:' + m.box.x + 'px;top:' + m.box.y + 'px;width:' + m.box.width + 'px;height:' + m.box.height + 'px;';
    const t = document.createElement('div');
    t.textContent = String(m.id);
    t.style.cssText = 'position:absolute;top:-2px;left:-2px;background:#e11;color:#fff;font:bold 11px sans-serif;padding:0 3px;';
    b.appendChild(t);
    root.appendChild(b);
  }
  document.body.appendChild(root);
  return marks;
})()`;

const CLEANUP_SCRIPT = `(() => {
  const root = document.getElementById('${OVERLAY_ROOT_ID}');
  if (root) root.remove();
  for (const el of document.querySelectorAll('[data-ai-mark]')) el.removeAttribute('data-ai-mark');
  return true;
})()`;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface GeneratedMarks {
  marks: SomMark[];
  screenshotBase64?: string;
  /** Idempotent removal of the overlay + all data-ai-mark attributes. */
  cleanup: () => Promise<void>;
}

/**
 * Generate Set-of-Mark overlays on a live Playwright page. Returns marks plus a
 * `cleanup` the caller MUST invoke (best wrapped in try/finally).
 *
 * @param withScreenshot capture a JPEG screenshot (only when a vision model
 *   will consume it).
 */
export async function generateSetOfMarks(
  page: Page,
  opts: { withScreenshot?: boolean } = {}
): Promise<GeneratedMarks> {
  const cleanup = async () => {
    try { await page.evaluate(CLEANUP_SCRIPT as any); } catch { /* idempotent best-effort */ }
  };

  let marks: SomMark[] = [];
  try {
    marks = (await page.evaluate(COLLECT_SCRIPT as any)) as SomMark[];
  } catch (err) {
    await cleanup();
    throw err;
  }

  let screenshotBase64: string | undefined;
  if (opts.withScreenshot) {
    try {
      const buf = await page.screenshot({ type: "jpeg", quality: 70 });
      screenshotBase64 = buf.toString("base64");
    } catch {
      // Screenshot is optional; proceed with metadata only.
    }
  }

  return { marks, screenshotBase64, cleanup };
}
