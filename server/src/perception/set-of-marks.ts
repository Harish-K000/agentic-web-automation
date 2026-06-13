/**
 * perception/set-of-marks.ts — draw numbered boxes over interactive elements,
 * screenshot, then remove the overlay.
 *
 * The box number IS the element's backendNodeId (the same id the LLM uses in tool
 * calls), so the model can pick/confirm a control visually — especially icon-only
 * buttons. The overlay is injected into the live page (so screenshot pixels and CSS
 * coordinates share the same device-pixel-ratio) and removed in a finally block.
 */

import type { CdpLike } from "../browser/cdp.js";
import type { SnapshotElement } from "./snapshot.js";
import { captureScreenshot, type Screenshot } from "./screenshot.js";

export const MARK_CONTAINER_ID = "__som_overlay__";

interface Mark {
  id: number;
  role: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function injectExpression(marks: Mark[]): string {
  const json = JSON.stringify(marks).replace(/</g, "\\u003c");
  return `(function(marks, cid){
    var old = document.getElementById(cid); if (old) old.remove();
    var c = document.createElement('div');
    c.id = cid;
    c.setAttribute('aria-hidden','true');
    c.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;margin:0;padding:0;pointer-events:none;z-index:2147483647';
    var colors = {button:'#FF6B6B',link:'#96CEB4',textbox:'#4ECDC4',combobox:'#4ECDC4',searchbox:'#4ECDC4',checkbox:'#FFD93D',radio:'#FFD93D',switch:'#FFD93D'};
    for (var i=0;i<marks.length;i++){
      var m = marks[i];
      var col = colors[m.role] || '#888888';
      var box = document.createElement('div');
      box.style.cssText = 'position:fixed;box-sizing:border-box;left:'+m.x+'px;top:'+m.y+'px;width:'+m.w+'px;height:'+m.h+'px;border:2px solid '+col;
      var lab = document.createElement('div');
      lab.textContent = String(m.id);
      var ly = m.y - 13; if (ly < 0) ly = m.y;
      lab.style.cssText = 'position:fixed;left:'+m.x+'px;top:'+ly+'px;background:'+col+';color:#000;font:11px/13px monospace;padding:0 2px;white-space:nowrap';
      c.appendChild(box);
      c.appendChild(lab);
    }
    (document.body || document.documentElement).appendChild(c);
    return true;
  })(JSON.parse('${json.replace(/'/g, "\\'")}'), '${MARK_CONTAINER_ID}')`;
}

const REMOVE_EXPRESSION = `(function(cid){
  var o = document.getElementById(cid); if (o) o.remove(); return true;
})('${MARK_CONTAINER_ID}')`;

/**
 * Draw set-of-marks for `elements`, capture a screenshot, and clean up. Returns
 * null if the screenshot fails (best-effort — never throws into the loop).
 */
export async function withMarks(
  cdp: CdpLike,
  elements: SnapshotElement[],
): Promise<Screenshot | null> {
  const marks: Mark[] = elements
    .filter((e) => e.bounds && e.bounds.width > 0 && e.bounds.height > 0)
    .map((e) => ({
      id: e.id,
      role: e.role,
      x: Math.round(e.bounds!.x),
      y: Math.round(e.bounds!.y),
      w: Math.round(e.bounds!.width),
      h: Math.round(e.bounds!.height),
    }));

  try {
    await cdp.send("Runtime.evaluate", {
      expression: injectExpression(marks),
      returnByValue: true,
    });
    return await captureScreenshot(cdp);
  } catch {
    return null;
  } finally {
    await cdp
      .send("Runtime.evaluate", { expression: REMOVE_EXPRESSION, returnByValue: true })
      .catch(() => {});
  }
}
