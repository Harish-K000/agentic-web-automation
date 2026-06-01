/**
 * Aggregator listing ingestion (JobRight, Simplify.jobs, generic boards).
 *
 * A listing/detail page links OUT to the company application. We locate the
 * external "Apply" anchor in the LIVE DOM and return its href so the navigator
 * can follow the redirect chain to the company ATS.
 */

import type { ExecuteToolFn } from "../../browser-agent/types.js";

/**
 * Find the external apply link on the current page. Prefers explicit
 * "Apply"/"Apply now"/"Apply externally" anchors; returns an absolute URL.
 */
export async function extractApplyLink(executeTool: ExecuteToolFn): Promise<string | undefined> {
  const r = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: `(() => {
      const score = (t) => {
        t = (t || '').trim().toLowerCase();
        if (/apply externally|apply on company|apply on employer|apply now|apply for this/.test(t)) return 3;
        if (/^apply\\b/.test(t)) return 2;
        if (/apply/.test(t)) return 1;
        return 0;
      };
      let best = null, bestScore = 0;
      for (const el of document.querySelectorAll('a[href], button, [role="button"]')) {
        const s = score(el.textContent || el.getAttribute('aria-label'));
        if (s <= bestScore) continue;
        let href = el.tagName === 'A' ? el.href : (el.closest('a') ? el.closest('a').href : null);
        if (!href) {
          const dh = el.getAttribute('data-href') || el.getAttribute('data-url');
          if (dh) href = dh;
        }
        if (href && /^https?:/i.test(href)) { best = href; bestScore = s; }
      }
      return best;
    })()`,
  });
  const out = r.output;
  if (typeof out === "string" && /^https?:/i.test(out)) return out;
  if (out && typeof out === "object" && typeof (out as any).href === "string") return (out as any).href;
  return undefined;
}
