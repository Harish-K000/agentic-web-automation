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

import { flattenFrameIds, type CdpLike, type FrameTree } from "../browser/cdp.js";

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
  /** Nearest section heading — disambiguates generic controls ("Add", "Delete"). */
  section?: string;
  bounds: DOMRect | null;
  /** Owning frameId, for debugging / OOPIF routing. */
  frameId: string;
}

export interface Snapshot {
  url: string;
  title: string;
  elements: SnapshotElement[];
  /**
   * Page-level alert / status text (role=alert|status|alertdialog) — validation
   * banners and inline error messages. These are NON-interactive, so they're not
   * in `elements`; surfacing them tells the agent WHY a submit was rejected, not
   * just that a field is `invalid`.
   */
  messages: string[];
}

// ---------------------------------------------------------------------------
// AX node shape (subset of Accessibility.getFullAXTree)
// ---------------------------------------------------------------------------

interface AXNode {
  nodeId: string;
  childIds?: string[];
  backendDOMNodeId?: number;
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  ignored?: boolean;
  properties?: Array<{ name: string; value?: { value?: unknown } }>;
}

/** Max concurrent enrichNode calls — balances latency against renderer load. */
const ENRICH_CONCURRENCY = 8;

const INTERACTIVE_ROLES = new Set([
  "button", "link", "checkbox", "radio", "combobox", "listbox", "menuitem",
  "menuitemcheckbox", "menuitemradio", "option", "searchbox", "slider",
  "spinbutton", "switch", "tab", "textbox", "treeitem",
]);

/** Non-interactive roles whose accessible name carries validation/error text. */
const MESSAGE_ROLES = new Set(["alert", "status", "alertdialog"]);
/** Cap message collection so a chatty live-region page can't blow up the prompt. */
const MAX_MESSAGES = 8;
const MAX_MESSAGE_LEN = 240;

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

  // Collect interactive candidates (dedup by backendNodeId) first, then enrich
  // with bounded concurrency. enrichNode is 3 CDP round-trips each, so serial
  // enrichment dominates step latency on dense pages; capped parallelism keeps
  // it fast without flooding the renderer (the occlusion check runs in-page).
  const candidates: Array<{ ax: AXNode; backendNodeId: number; role: string }> = [];
  const seen = new Set<number>();
  for (const ax of axNodes) {
    if (ax.ignored) continue;
    const role = ax.role?.value ?? "";
    if (!INTERACTIVE_ROLES.has(role)) continue;
    const backendNodeId = ax.backendDOMNodeId;
    if (typeof backendNodeId !== "number" || seen.has(backendNodeId)) continue;
    seen.add(backendNodeId);
    candidates.push({ ax, backendNodeId, role });
  }

  const enrichedList = await mapWithConcurrency(candidates, ENRICH_CONCURRENCY, (c) =>
    enrichNode(cdp, c.backendNodeId),
  );

  const elements: SnapshotElement[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const { ax, backendNodeId, role } = candidates[i]!;
    const enriched = enrichedList[i];
    if (!enriched || !enriched.visible) continue;
    // Genuinely unreachable: center covered by a modal/overlay. Drop it.
    if (enriched.modalBlocked) continue;

    elements.push({
      id: backendNodeId,
      role,
      label: (ax.name?.value as string) ?? "",
      tag: enriched.tag,
      inputType: enriched.type,
      // Live DOM value wins when the element has a value prop (even ""), so a
      // cleared field isn't masked by a stale async AX value. Only fall back to
      // AX when there is no value prop at all (custom non-form widgets).
      value: enriched.hasValueProp ? enriched.value : String(ax.value?.value ?? ""),
      required: hasProp(ax, "required"),
      disabled: hasProp(ax, "disabled"),
      checked: axChecked(ax),
      invalid: axInvalid(ax),
      occluded: enriched.occluded || undefined,
      automationId: enriched.automationId || undefined,
      section: enriched.section || undefined,
      bounds: enriched.bounds,
      frameId: frameOfBackend.get(backendNodeId) ?? frames[0] ?? "",
    });
  }

  // Validation banners / inline errors: gather the text under every alert/status
  // node (dedup, capped). These are non-interactive so they never reach the
  // element list — but they're exactly the text that explains a rejected submit.
  // A generic alert container has no computed accessible name; its text lives in
  // descendant StaticText AX nodes, so we walk the subtree rather than read .name.
  const byId = new Map<string, AXNode>();
  for (const n of axNodes) byId.set(n.nodeId, n);
  const messages: string[] = [];
  const seenMsg = new Set<string>();
  for (const ax of axNodes) {
    if (ax.ignored) continue;
    if (!MESSAGE_ROLES.has(ax.role?.value ?? "")) continue;
    const text = axSubtreeText(ax, byId).replace(/\s+/g, " ").trim();
    if (!text) continue;
    const clipped = text.length > MAX_MESSAGE_LEN ? text.slice(0, MAX_MESSAGE_LEN) + "…" : text;
    if (seenMsg.has(clipped)) continue;
    seenMsg.add(clipped);
    messages.push(clipped);
    if (messages.length >= MAX_MESSAGES) break;
  }

  const url = (await safeEval<string>(cdp, "location.href")) ?? "";
  const title = (await safeEval<string>(cdp, "document.title")) ?? "";
  return { url, title, elements, messages };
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

/**
 * Map `items` through `fn` with at most `limit` in-flight at once, preserving
 * input order in the result. A fixed pool of workers pulls from a shared cursor.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]!, i);
    }
  }
  const pool = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(pool);
  return results;
}

async function listFrameIds(cdp: CdpLike): Promise<string[]> {
  try {
    const tree = await cdp.send<{ frameTree: FrameTree }>("Page.getFrameTree");
    return flattenFrameIds(tree.frameTree);
  } catch {
    return [];
  }
}

interface EnrichedNode {
  tag: string;
  type: string;
  value: string;
  /** True when the element exposes a `value` property at all (input/select/custom). */
  hasValueProp: boolean;
  automationId: string;
  /** Nearest ancestor section heading text, for disambiguating generic controls. */
  section: string;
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
        let value = '', hasValueProp = false;
        try {
          if ('value' in el) { hasValueProp = true; value = el.value != null ? String(el.value) : ''; }
        } catch (e) {}

        // Section context: the heading of the closest ancestor that contains one.
        // Disambiguates generic controls ("Add" under Work Experience vs Education).
        let section = '';
        try {
          let p = el.parentElement;
          for (let depth = 0; p && depth < 8 && !section; depth++) {
            const h = p.querySelector && p.querySelector('h1,h2,h3,h4,h5,[role="heading"]');
            if (h && h.textContent) {
              const t = h.textContent.replace(/\\s+/g, ' ').trim();
              if (t && t.length <= 80) section = t;
            }
            p = p.parentElement;
          }
        } catch (e) {}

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
            // Composed-path ancestry: climb parentNode AND across shadow
            // boundaries (a ShadowRoot has no parentNode but exposes .host).
            // Node.contains() stops at shadow boundaries, so el rendering its
            // own content inside an open shadow root would look "covered" — this
            // does not. related === same logical element across shadow trees.
            const inLineage = (a, b) => {
              let n = a;
              while (n) {
                if (n === b) return true;
                n = n.parentNode || n.host || null;
              }
              return false;
            };
            const related = top && (inLineage(top, el) || inLineage(el, top));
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
          hasValueProp: hasValueProp,
          section: section,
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

/**
 * Concatenate the accessible-name text of an AX node and its descendants (the
 * alert/status text lives in child StaticText nodes, not the container's name).
 * Depth-bounded and order-preserving; duplicate fragments are dropped so a node
 * whose name is ALSO computed from its contents isn't counted twice.
 */
function axSubtreeText(node: AXNode, byId: Map<string, AXNode>, depth = 0): string {
  if (depth > 8) return "";
  const parts: string[] = [];
  const seen = new Set<string>();
  const push = (s: string) => {
    const t = s.trim();
    if (t && !seen.has(t)) { seen.add(t); parts.push(t); }
  };
  push(String(node.name?.value ?? ""));
  for (const cid of node.childIds ?? []) {
    const child = byId.get(cid);
    if (child && !child.ignored) push(axSubtreeText(child, byId, depth + 1));
  }
  return parts.join(" ");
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
