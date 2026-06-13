/**
 * action/act.ts — execute browser actions by backendNodeId.
 *
 * Addressing by backendNodeId (resolved via DOM.resolveNode) pierces closed
 * shadow roots and same-process iframes natively — no page-context selector
 * needed. For OOPIF the caller passes the appropriate session for that frame.
 *
 * Self-heal: when DOM.resolveNode fails (element recycled after re-render),
 * the caller supplies role+label hints; we scan the current snapshot for a
 * fresh match and retry once. Pattern from Hanzi extension element-resolver.js.
 *
 * Reference: browser-use actor/element.py, Hanzi element-resolver.js (patterns only).
 */

import type { CdpLike } from "../browser/cdp.js";
import { captureSnapshot } from "../perception/snapshot.js";
import { selectFromVirtualList } from "./widgets.js";

/** Roles an opened ARIA dropdown renders its choices as. */
const OPTION_ROLES = new Set(["option", "menuitem", "treeitem", "radio"]);

export interface ActResult {
  ok: boolean;
  output: string;
}

export interface SelfHealHints {
  role?: string;
  label?: string;
  tag?: string;
}

// ---------------------------------------------------------------------------
// Fill a text field (React-compatible)
// ---------------------------------------------------------------------------

/**
 * Fill a text/search/textarea field.
 * Uses the native-value-setter React trick + input+change events so React
 * state updates. Falls back to Input.insertText after focusing.
 */
export async function fillField(
  cdp: CdpLike,
  backendNodeId: number,
  value: string,
  hints?: SelfHealHints,
): Promise<ActResult> {
  const objectId = await resolveNode(cdp, backendNodeId, hints);
  if (!objectId) {
    return { ok: false, output: `Cannot resolve element ${backendNodeId}` };
  }

  try {
    // Scroll into view first
    await scrollIntoView(cdp, backendNodeId);

    // React-compatible value setter: set native value, fire input + change
    const res = await cdp.send<any>("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      awaitPromise: true,
      functionDeclaration: `function(val) {
        try {
          // Focus
          this.focus();
          // React native value setter (bypasses React's synthetic handler)
          const proto = Object.getPrototypeOf(this);
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) {
            setter.call(this, val);
          } else {
            this.value = val;
          }
          // Fire events React and vanilla JS both listen to
          this.dispatchEvent(new Event('input', { bubbles: true }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
          // Blur so blur-gated validation runs and dependent fields reveal
          // (Formik default, react-hook-form onBlur/onTouched). focusout bubbles
          // for libraries that listen on the form root.
          if (typeof this.blur === 'function') this.blur();
          this.dispatchEvent(new Event('focusout', { bubbles: true }));
          return { ok: true, got: this.value };
        } catch(e) {
          return { ok: false, error: String(e) };
        }
      }`,
      arguments: [{ value }],
    });

    const v = res?.result?.value;
    if (v?.ok) return { ok: true, output: `Filled with "${value}"` };

    // Fallback: Input.insertText after select-all
    await focusAndInsert(cdp, objectId, value);
    return { ok: true, output: `Filled (insertText) with "${value}"` };
  } catch (e: any) {
    return { ok: false, output: `Fill failed: ${e?.message ?? e}` };
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Click an element
// ---------------------------------------------------------------------------

export async function clickElement(
  cdp: CdpLike,
  backendNodeId: number,
  hints?: SelfHealHints,
): Promise<ActResult> {
  const objectId = await resolveNode(cdp, backendNodeId, hints);
  if (!objectId) {
    return { ok: false, output: `Cannot resolve element ${backendNodeId}` };
  }

  try {
    await scrollIntoView(cdp, backendNodeId);

    // Get center coordinates from box model
    const coords = await getCenter(cdp, backendNodeId);
    if (coords) {
      await dispatchMouseClick(cdp, coords.x, coords.y);
      return { ok: true, output: `Clicked at (${coords.x.toFixed(0)}, ${coords.y.toFixed(0)})` };
    }

    // Fallback: Runtime.callFunctionOn this.click()
    await cdp.send("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      functionDeclaration: "function() { if (typeof this.click === 'function') this.click(); return true; }",
    });
    return { ok: true, output: "Clicked (JS fallback)" };
  } catch (e: any) {
    return { ok: false, output: `Click failed: ${e?.message ?? e}` };
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Select option in a <select> or ARIA listbox
// ---------------------------------------------------------------------------

export async function selectOption(
  cdp: CdpLike,
  backendNodeId: number,
  value: string,
  hints?: SelfHealHints,
): Promise<ActResult> {
  const objectId = await resolveNode(cdp, backendNodeId, hints);
  if (!objectId) return { ok: false, output: `Cannot resolve element ${backendNodeId}` };

  try {
    await scrollIntoView(cdp, backendNodeId);

    const res = await cdp.send<any>("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      functionDeclaration: `function(val) {
        // Native <select>
        if (this.tagName === 'SELECT') {
          const opts = Array.from(this.options);
          const opt = opts.find(o => o.value === val || o.text.trim() === val ||
            o.text.toLowerCase().includes(val.toLowerCase()));
          if (opt) {
            this.value = opt.value;
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true };
          }
          return { ok: false, msg: 'option not found' };
        }
        // ARIA combobox / listbox: open then click matching option
        this.click();
        return { ok: true, needsSearch: true };
      }`,
      arguments: [{ value }],
    });

    const v = res?.result?.value;
    if (v?.ok && !v.needsSearch) return { ok: true, output: `Selected "${value}"` };

    // ARIA widget: the dropdown is now open. Recapture the AX tree — it spans
    // OPEN/CLOSED/NESTED shadow roots natively — and click the matching option by
    // its backendNodeId. This pierces shadow DOM where a page-context
    // querySelectorAll cannot.
    await sleep(300);
    const want = value.toLowerCase();
    const fresh = await captureSnapshot(cdp).catch(() => null);
    const match = fresh?.elements.find(
      (e) => OPTION_ROLES.has(e.role) && e.label.toLowerCase().includes(want),
    );
    if (match) {
      const click = await clickElement(cdp, match.id, { role: match.role, label: match.label, tag: match.tag });
      if (click.ok) {
        // We clicked the option whose label matches the target — that IS the
        // action. Report success and move on; do NOT hedge with "unverified",
        // which makes the agent anxiously re-open the dropdown (it burned 40
        // steps doing exactly that on a Workday phone-code field). If the
        // selection genuinely didn't stick, the form's own required-field
        // validation surfaces it later and the agent retries with that context.
        const committed = await verifyOptionCommitted(cdp, backendNodeId, value);
        return {
          ok: true,
          output: committed
            ? `Selected "${value}" (confirmed)`
            : `Selected "${value}" — clicked the matching option; verify on next snapshot`,
        };
      }
    }

    // Virtualized list: the target may live outside the mounted window, so the AX
    // re-capture above can't see it. Scroll-by-index scan handles ReactVirtualized
    // / Workday-style lists on ANY site (previously only reachable via workday.ts).
    const vl = await selectFromVirtualList(cdp, null, value);
    if (vl.ok) return { ok: true, output: `Selected "${value}" (virtual list)` };

    // Last-resort fallback: light-DOM page-context scan (no shadow piercing).
    const clicked = await cdp.send<any>("Runtime.evaluate", {
      expression: `(function(val) {
        const opts = document.querySelectorAll('[role="option"], [role="menuitem"], [role="treeitem"], [role="radio"]');
        for (const o of opts) {
          if (o.textContent.trim().toLowerCase().includes(val.toLowerCase())) {
            o.click();
            return true;
          }
        }
        return false;
      })(${JSON.stringify(value)})`,
      returnByValue: true,
      awaitPromise: true,
    });

    return clicked?.result?.value
      ? { ok: true, output: `Selected ARIA option "${value}"` }
      : { ok: false, output: `Option "${value}" not found in dropdown` };
  } catch (e: any) {
    return { ok: false, output: `Select failed: ${e?.message ?? e}` };
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Upload a file to an <input type="file">
// ---------------------------------------------------------------------------

/**
 * Set the chosen file(s) on a file input. JS cannot assign input.files for
 * security, so this uses CDP DOM.setFileInputFiles, which accepts the
 * backendNodeId directly. Resume/cover-letter upload depends on this.
 */
export async function uploadFile(
  cdp: CdpLike,
  backendNodeId: number,
  filePath: string,
): Promise<ActResult> {
  const objectId = await resolveNode(cdp, backendNodeId);
  if (!objectId) return { ok: false, output: `Cannot resolve element ${backendNodeId}` };

  try {
    await scrollIntoView(cdp, backendNodeId);

    // The element the LLM targets is usually a "Select file" BUTTON that triggers
    // a hidden <input type=file>. JS can't set input.files, and the hidden input
    // isn't in the snapshot — so find it from the button and set files via CDP.
    const res = await cdp.send<any>("Runtime.callFunctionOn", {
      objectId,
      returnByValue: false,
      functionDeclaration: `function() {
        const isFile = (n) => n && n.tagName === 'INPUT' && n.type === 'file';
        if (isFile(this)) return this;
        let p = this;
        for (let d = 0; p && d < 6; d++) {
          const inp = p.querySelector && p.querySelector('input[type=file]');
          if (inp) return inp;
          p = p.parentElement;
        }
        return document.querySelector('input[type=file]');
      }`,
    });
    const fileObjectId = res?.result?.objectId;
    if (!fileObjectId) {
      return { ok: false, output: "No file input found near this element" };
    }

    await cdp.send("DOM.setFileInputFiles", { objectId: fileObjectId, files: [filePath] });
    await cdp.send("Runtime.releaseObject", { objectId: fileObjectId }).catch(() => {});
    return { ok: true, output: `Uploaded ${filePath}` };
  } catch (e: any) {
    return { ok: false, output: `Upload failed: ${e?.message ?? e}` };
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Press a key (focus the element, then dispatch keydown + keyup)
// ---------------------------------------------------------------------------

/** Supported keys → CDP code + virtual key code (+ text for printable Enter). */
const KEY_MAP: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Tab: { code: "Tab", vk: 9 },
  Escape: { code: "Escape", vk: 27 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
};

/**
 * Focus the element by backendNodeId and dispatch a single key press. Used to
 * trigger remote typeahead searches (fill -> pressKey("Enter")) and keyboard
 * navigation, replacing the Workday-specific Enter handling.
 */
export async function pressKey(
  cdp: CdpLike,
  backendNodeId: number,
  key: string,
  hints?: SelfHealHints,
): Promise<ActResult> {
  const k = KEY_MAP[key];
  if (!k) return { ok: false, output: `Unsupported key "${key}" (supported: ${Object.keys(KEY_MAP).join(", ")})` };

  const objectId = await resolveNode(cdp, backendNodeId, hints);
  if (!objectId) return { ok: false, output: `Cannot resolve element ${backendNodeId}` };

  try {
    await cdp.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: "function() { if (typeof this.focus === 'function') this.focus(); }",
    }).catch(() => {});

    const base = { key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(k.text ? { text: k.text } : {}) });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    return { ok: true, output: `Pressed ${key}` };
  } catch (e: any) {
    return { ok: false, output: `Press key failed: ${e?.message ?? e}` };
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Scroll element or whole page
// ---------------------------------------------------------------------------

export async function scrollElement(
  cdp: CdpLike,
  backendNodeId?: number,
  direction: "down" | "up" = "down",
): Promise<ActResult> {
  const delta = direction === "down" ? 600 : -600;
  if (backendNodeId) {
    await scrollIntoView(cdp, backendNodeId);
    // Honor the direction too: scroll the element's nearest scrollable ancestor
    // (falling back to the window) so "scroll down near X" actually moves content.
    const objectId = await resolveNode(cdp, backendNodeId);
    if (objectId) {
      await cdp.send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: `function(d) {
          const scrollable = (n) => {
            try { const s = getComputedStyle(n); return /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight; }
            catch (e) { return false; }
          };
          let p = this;
          while (p && !scrollable(p)) p = p.parentElement;
          if (p) p.scrollTop += d; else window.scrollBy(0, d);
        }`,
        arguments: [{ value: delta }],
      }).catch(() => {});
      await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
    return { ok: true, output: `Scrolled to element ${backendNodeId} (${direction})` };
  }
  await cdp.send("Runtime.evaluate", {
    expression: `window.scrollBy(0, ${delta})`,
    returnByValue: true,
  }).catch(() => {});
  return { ok: true, output: `Scrolled page ${direction}` };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/**
 * Best-effort check that a selected option committed: re-snapshot and see if the
 * value now shows on the combobox itself or anywhere on the page. Never returns
 * a false failure — when it can't tell, callers still treat the click as ok.
 */
async function verifyOptionCommitted(cdp: CdpLike, backendNodeId: number, value: string): Promise<boolean> {
  const snap = await captureSnapshot(cdp).catch(() => null);
  if (!snap) return false;
  const want = value.toLowerCase();
  // Match on BOTH value and label — comboboxes (Workday phone code, country) show
  // the committed selection as the element's accessible LABEL, not its value.
  // Also accept partial overlap either direction (displayed text may be shorter,
  // e.g. "+1", or longer than the queried value).
  const hit = (s: string | undefined) => {
    const t = (s ?? "").toLowerCase();
    return t !== "" && (t.includes(want) || (want.length > 3 && want.includes(t) && t.length > 3));
  };
  return snap.elements.some((e) => hit(e.value) || hit(e.label));
}

async function resolveNode(
  cdp: CdpLike,
  backendNodeId: number,
  hints?: SelfHealHints,
): Promise<string | null> {
  try {
    const resolved = await cdp.send<any>("DOM.resolveNode", { backendNodeId });
    if (resolved?.object?.objectId) return resolved.object.objectId;
  } catch {
    // fall through to self-heal
  }

  if (!hints?.role && !hints?.label && !hints?.tag) return null;

  // Self-heal: scan current AX tree for role+label match
  return selfHeal(cdp, hints);
}

async function selfHeal(cdp: CdpLike, hints: SelfHealHints): Promise<string | null> {
  const role = (hints.role ?? "").toLowerCase().trim();
  const label = (hints.label ?? "").toLowerCase().trim();
  const tag = (hints.tag ?? "").toLowerCase().trim();
  // Need at least one structural hint, else we'd match anything.
  if (!role && !tag) return null;

  // Re-capture the AX snapshot — it spans OPEN/CLOSED/NESTED shadow roots, so a
  // re-rendered element inside a Web Component is still found, unlike a
  // page-context querySelectorAll which stops at shadow boundaries.
  const snap = await captureSnapshot(cdp).catch(() => null);
  if (!snap) return null;

  const match = snap.elements.find((e) => {
    if (role && e.role.toLowerCase() !== role) return false;
    if (tag && e.tag.toLowerCase() !== tag) return false;
    if (label && !e.label.toLowerCase().includes(label)) return false;
    return true;
  });
  if (!match) return null;

  // Resolve the FRESH backendNodeId to an objectId for callFunctionOn.
  try {
    const resolved = await cdp.send<any>("DOM.resolveNode", { backendNodeId: match.id });
    return resolved?.object?.objectId ?? null;
  } catch {
    return null;
  }
}

async function scrollIntoView(cdp: CdpLike, backendNodeId: number): Promise<void> {
  try {
    await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
  } catch {
    // Best-effort; if the element isn't found, act will still try
  }
}

async function getCenter(
  cdp: CdpLike,
  backendNodeId: number,
): Promise<{ x: number; y: number } | null> {
  try {
    const box = await cdp.send<any>("DOM.getBoxModel", { backendNodeId });
    const quad = box?.model?.content as number[] | undefined;
    if (quad && quad.length >= 8) {
      return {
        x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4,
        y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4,
      };
    }
  } catch {
    // no box model
  }
  return null;
}

async function dispatchMouseClick(cdp: CdpLike, x: number, y: number): Promise<void> {
  const base = { x, y, button: "left", clickCount: 1 } as const;
  await cdp.send("Input.dispatchMouseEvent", { ...base, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...base, type: "mousePressed" });
  await cdp.send("Input.dispatchMouseEvent", { ...base, type: "mouseReleased" });
}

async function focusAndInsert(cdp: CdpLike, objectId: string, value: string): Promise<void> {
  // Focus and clear deterministically. The old Ctrl+A (modifiers:2) only selects
  // all on Windows/Linux — on macOS Ctrl+A moves to line start, so insertText
  // would APPEND, doubling the value. Clearing value="" first is platform-safe.
  await cdp.send("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: `function() {
      this.focus();
      try { if ('value' in this) { this.value = ''; this.dispatchEvent(new Event('input', { bubbles: true })); } } catch (e) {}
    }`,
  }).catch(() => {});
  await cdp.send("Input.insertText", { text: value });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
