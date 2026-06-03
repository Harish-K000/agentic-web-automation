/**
 * perception/snapshot.ts — the single perception layer.
 *
 * Produces an indexed list of interactive elements keyed by CDP `backendNodeId`,
 * which is the stable address used for every action. Built from the accessibility
 * tree (one `Accessibility.getFullAXTree` per frame, merged) so it sees content
 * inside OPEN, CLOSED, and NESTED shadow roots natively — the browser's a11y tree
 * spans shadow boundaries, and we never resolve through page-context querySelector,
 * so no shadow piercer is required. Each node is enriched (tag/bounds/value/...) by
 * resolving its backendNodeId once.
 *
 * Same-process iframes are covered by the per-frame AX merge here. Out-of-process
 * iframes (OOPIF) require a separate CDP session per target and are added in Slice B.
 *
 * Reference patterns (read-only, ideas not code): browser-use service.py
 * (_get_ax_tree_for_all_frames), Stagehand capture.ts (per-frame merge).
 */

import type { CdpLike } from "../browser/cdp.js";

export interface DOMRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapshotElement {
  /** Stable address for every action: the CDP backendNodeId. */
  id: number;
  /** ARIA role from the AX tree (e.g. "textbox", "combobox", "button", "radio"). */
  role: string;
  /** Accessible name. */
  label: string;
  /** Lowercased tag name (e.g. "input", "button"). */
  tag: string;
  /** input type attribute, when present. */
  inputType: string;
  /** Current value (input/textarea/select value). */
  value: string;
  required: boolean;
  disabled: boolean;
  checked?: boolean;
  /** aria-invalid / AX invalid state. */
  invalid: boolean;
  /** Center covered by an unrelated element, but NOT modal-blocked (still fillable). */
  occluded?: boolean;
  /** data-automation-id (Workday and similar ATS). */
  automationId?: string;
  bounds: DOMRect | null;
  /** Owning frameId, for debugging / OOPIF routing. */
  frameId: string;
}

export interface Snapshot {
  url: string;
  title: string;
  elements: SnapshotElement[];
}

// ---------------------------------------------------------------------------
// AX node shape (subset of Accessibility.getFullAXTree)
// ---------------------------------------------------------------------------

interface AXNode {
  nodeId: string;
  backendDOMNodeId?: number;
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  ignored?: boolean;
  properties?: Array<{ name: string; value?: { value?: unknown } }>;
}

const INTERACTIVE_ROLES = new Set([
  "button", "link", "checkbox", "radio", "combobox", "listbox", "menuitem",
  "menuitemcheckbox", "menuitemradio", "option", "searchbox", "slider",
  "spinbutton", "switch", "tab", "textbox", "treeitem",
]);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Build the indexed snapshot for the page the session is attached to.
 *
 * `frameIds` is optional; when omitted we enumerate the frame tree ourselves. For
 * OOPIF support (Slice B) the caller can pass extra sessions; here a single session
 * covers the main frame plus all same-process descendants.
 */
export async function captureSnapshot(cdp: CdpLike, frameIds?: string[]): Promise<Snapshot> {
  const frames = frameIds ?? (await listFrameIds(cdp));

  // One AX tree per frame, merged. return-exceptions semantics: a child frame that
  // detaches mid-request (ad iframes) must not void the rest of the snapshot.
  const axNodes: AXNode[] = [];
  const frameOfBackend = new Map<number, string>();
  for (const frameId of frames) {
    let res: { nodes?: AXNode[] } | null = null;
    try {
      res = await cdp.send("Accessibility.getFullAXTree", { frameId });
    } catch {
      // OOPIF on another session, or a detached frame — skip (Slice B adds OOPIF).
      continue;
    }
    for (const n of res?.nodes ?? []) {
      axNodes.push(n);
      if (typeof n.backendDOMNodeId === "number") {
        frameOfBackend.set(n.backendDOMNodeId, frameId);
      }
    }
  }

  const elements: SnapshotElement[] = [];
  const seen = new Set<number>();

  for (const ax of axNodes) {
    if (ax.ignored) continue;
    const role = ax.role?.value ?? "";
    if (!INTERACTIVE_ROLES.has(role)) continue;
    const backendNodeId = ax.backendDOMNodeId;
    if (typeof backendNodeId !== "number" || seen.has(backendNodeId)) continue;
    seen.add(backendNodeId);

    const enriched = await enrichNode(cdp, backendNodeId);
    if (!enriched || !enriched.visible) continue;
    // Genuinely unreachable: center covered by a modal/overlay. Drop it.
    if (enriched.modalBlocked) continue;

    elements.push({
      id: backendNodeId,
      role,
      label: (ax.name?.value as string) ?? "",
      tag: enriched.tag,
      inputType: enriched.type,
      value: enriched.value || String(ax.value?.value ?? ""),
      required: hasProp(ax, "required"),
      disabled: hasProp(ax, "disabled"),
      checked: axChecked(ax),
      invalid: axInvalid(ax),
      occluded: enriched.occluded || undefined,
      automationId: enriched.automationId || undefined,
      bounds: enriched.bounds,
      frameId: frameOfBackend.get(backendNodeId) ?? frames[0] ?? "",
    });
  }

  const url = (await safeEval<string>(cdp, "location.href")) ?? "";
  const title = (await safeEval<string>(cdp, "document.title")) ?? "";
  return { url, title, elements };
}

/** Convenience: only the fillable form fields (drops buttons/links). */
export function fieldsOf(snapshot: Snapshot): SnapshotElement[] {
  const FIELD_ROLES = new Set([
    "textbox", "combobox", "spinbutton", "slider", "searchbox",
    "checkbox", "radio", "listbox", "switch",
  ]);
  return snapshot.elements.filter((e) => FIELD_ROLES.has(e.role));
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

interface ProtocolFrameTree {
  frame: { id: string };
  childFrames?: ProtocolFrameTree[];
}

async function listFrameIds(cdp: CdpLike): Promise<string[]> {
  try {
    const tree = await cdp.send<{ frameTree: ProtocolFrameTree }>("Page.getFrameTree");
    const ids: string[] = [];
    (function walk(node: ProtocolFrameTree) {
      ids.push(node.frame.id);
      for (const c of node.childFrames ?? []) walk(c);
    })(tree.frameTree);
    return ids;
  } catch {
    return [];
  }
}

interface EnrichedNode {
  tag: string;
  type: string;
  value: string;
  automationId: string;
  bounds: DOMRect | null;
  visible: boolean;
  /** Center point covered by an unrelated element. */
  occluded: boolean;
  /** The covering element lives inside a modal/overlay context → unreachable. */
  modalBlocked: boolean;
}

/**
 * Resolve a backendNodeId to a JS object and read everything we need in ONE
 * callFunctionOn. Works across closed shadow + same-process iframes because the
 * backendNodeId is resolved by Chrome, not by a page-context selector.
 */
async function enrichNode(cdp: CdpLike, backendNodeId: number): Promise<EnrichedNode | null> {
  let objectId: string | undefined;
  try {
    const resolved = await cdp.send<any>("DOM.resolveNode", { backendNodeId });
    objectId = resolved?.object?.objectId;
  } catch {
    return null;
  }
  if (!objectId) return null;

  try {
    const res = await cdp.send<any>("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        const el = this;
        let r = null;
        try { r = el.getBoundingClientRect(); } catch (e) {}
        const get = (a) => { try { return el.getAttribute ? (el.getAttribute(a) || '') : ''; } catch (e) { return ''; } };
        let value = '';
        try { value = ('value' in el && el.value != null) ? String(el.value) : ''; } catch (e) {}

        // ── Occlusion: shadow-piercing elementFromPoint at the element's center ──
        let occluded = false, modalBlocked = false;
        try {
          if (r && r.width > 0 && r.height > 0) {
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            let top = document.elementFromPoint(cx, cy);
            while (top && top.shadowRoot) {
              const deeper = top.shadowRoot.elementFromPoint(cx, cy);
              if (!deeper || deeper === top) break;
              top = deeper;
            }
            const related = top && (top === el || el.contains(top) || top.contains(el));
            occluded = !!(top && !related);
            if (occluded) {
              let p = top;
              while (p) {
                let pos = '';
                try { pos = getComputedStyle(p).position; } catch (e) {}
                const z = parseInt((p.style && p.style.zIndex) || '0', 10) || 0;
                const role = p.getAttribute ? p.getAttribute('role') : null;
                const ariaModal = p.getAttribute ? p.getAttribute('aria-modal') : null;
                if (role === 'dialog' || ariaModal === 'true' || (pos === 'fixed' && z >= 1)) {
                  modalBlocked = true; break;
                }
                p = p.parentElement || (p.getRootNode && p.getRootNode().host) || null;
              }
            }
          }
        } catch (e) {}

        return {
          tag: el.tagName ? el.tagName.toLowerCase() : '',
          type: get('type'),
          automationId: get('data-automation-id'),
          value: value,
          bounds: r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null,
          visible: !!(r && r.width > 0 && r.height > 0),
          occluded: occluded,
          modalBlocked: modalBlocked,
        };
      }`,
    });
    const v = res?.result?.value;
    if (!v) return null;
    return v as EnrichedNode;
  } catch {
    return null;
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

function hasProp(ax: AXNode, name: string): boolean {
  return ax.properties?.find((p) => p.name === name)?.value?.value === true;
}

function axChecked(ax: AXNode): boolean | undefined {
  const c = ax.properties?.find((p) => p.name === "checked")?.value?.value;
  if (c === true || c === "true") return true;
  if (c === false || c === "false") return false;
  return undefined;
}

/**
 * AX `invalid` is a token: true/"true"/"grammar"/"spelling" all mean invalid;
 * false/"false"/absent mean valid.
 */
function axInvalid(ax: AXNode): boolean {
  const v = ax.properties?.find((p) => p.name === "invalid")?.value?.value;
  if (v === true) return true;
  if (typeof v === "string") return v !== "" && v !== "false";
  return false;
}

async function safeEval<T>(cdp: CdpLike, expression: string): Promise<T | undefined> {
  try {
    const res = await cdp.send<any>("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (res?.exceptionDetails) return undefined;
    return res?.result?.value as T;
  } catch {
    return undefined;
  }
}
