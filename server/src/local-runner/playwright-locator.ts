/**
 * Playwright Locator Resolver
 *
 * Resolves a semantic ref descriptor (produced by active-snapshot or an
 * adapter) to a single, actionable Playwright Locator, following the priority
 * order required by the spec:
 *
 *   1. exact [data-hanzi-id="N"]
 *   2. exact [data-hanzi-overlay-id="N"]
 *   3. role + accessible name        (getByRole)
 *   4. label                          (getByLabel)
 *   5. placeholder                    (getByPlaceholder)
 *   6. test id / automation id        (getByTestId / [data-automation-id])
 *   7. visible text                   (getByText / getByRole name)
 *   8. CSS selector                   (last resort)
 *
 * Ambiguity: if a resolved locator matches >1 element and the orchestrator did
 * not provide enough disambiguating context, we DO NOT silently `.first()`.
 * We return a structured AMBIGUOUS_MATCH blocker with candidate texts so the
 * orchestrator can ask for a choice. (https://playwright.dev/docs/locators —
 * strict-mode + .first() warning.)
 *
 * Open shadow DOM is pierced automatically by Playwright locators; closed
 * shadow roots are unsupported and surfaced upstream as a structured blocker.
 */

import type { Page, Locator } from "playwright-core";
import type { LowLevelToolResult } from "../browser-agent/types.js";

export interface RefDescriptor {
  /** A CSS selector ref like `[data-hanzi-id="5"]`, or any CSS selector. */
  ref?: string;
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  testId?: string;
  automationId?: string;
  text?: string;
  css?: string;
}

export type ResolveResult =
  | { ok: true; locator: Locator; kind: ElementKind; strategy: string }
  | { ok: false; toolResult: LowLevelToolResult };

export type ElementKind =
  | "text"
  | "textarea"
  | "select"
  | "checkbox"
  | "radio"
  | "button"
  | "contenteditable"
  | "other";

/**
 * Build an ordered list of candidate locator strategies from a descriptor.
 * Pure — unit-testable without a browser. Returns [{strategy, build(page)}].
 */
export function buildStrategies(
  desc: RefDescriptor
): Array<{ strategy: string; make: (page: Page) => Locator }> {
  const out: Array<{ strategy: string; make: (page: Page) => Locator }> = [];

  // 1 & 2: explicit hanzi refs (already CSS selectors)
  if (desc.ref) {
    const r = desc.ref;
    if (/data-hanzi-id=/.test(r)) {
      out.push({ strategy: "data-hanzi-id", make: (p) => p.locator(r) });
    } else if (/data-hanzi-overlay-id=/.test(r)) {
      out.push({ strategy: "data-hanzi-overlay-id", make: (p) => p.locator(r) });
    } else {
      // ref is some other CSS selector — keep it but at appropriate priority
      out.push({ strategy: "ref-css", make: (p) => p.locator(r) });
    }
  }

  // 3: role + accessible name
  if (desc.role && desc.name) {
    const role = desc.role as any;
    const name = desc.name;
    out.push({ strategy: "role+name", make: (p) => p.getByRole(role, { name, exact: false }) });
  }

  // 4: label
  if (desc.label) {
    const label = desc.label;
    out.push({ strategy: "label", make: (p) => p.getByLabel(label, { exact: false }) });
  }

  // 5: placeholder
  if (desc.placeholder) {
    const ph = desc.placeholder;
    out.push({ strategy: "placeholder", make: (p) => p.getByPlaceholder(ph, { exact: false }) });
  }

  // 6: test id / automation id
  if (desc.testId) {
    const t = desc.testId;
    out.push({ strategy: "testId", make: (p) => p.getByTestId(t) });
  }
  if (desc.automationId) {
    const a = desc.automationId;
    out.push({
      strategy: "automationId",
      make: (p) => p.locator(`[data-automation-id="${cssEscape(a)}"]`),
    });
  }

  // 7: visible text (buttons/options)
  if (desc.text) {
    const txt = desc.text;
    out.push({ strategy: "text", make: (p) => p.getByText(txt, { exact: false }) });
  }

  // 8: CSS last resort
  if (desc.css) {
    const c = desc.css;
    out.push({ strategy: "css", make: (p) => p.locator(c) });
  }

  return out;
}

/**
 * Resolve a descriptor to a single actionable locator. Tries strategies in
 * priority order; the first strategy that matches exactly one element wins.
 * If a strategy matches multiple elements and no later strategy resolves to
 * one, returns an AMBIGUOUS_MATCH blocker with candidates.
 */
export async function resolveLocator(
  page: Page,
  desc: RefDescriptor
): Promise<ResolveResult> {
  const strategies = buildStrategies(desc);
  if (strategies.length === 0) {
    return {
      ok: false,
      toolResult: {
        success: false,
        error: "No locator descriptor provided (need ref/role+name/label/placeholder/text/css).",
      },
    };
  }

  let ambiguousCandidates: string[] | null = null;

  for (const { strategy, make } of strategies) {
    const locator = make(page);
    let count: number;
    try {
      count = await locator.count();
    } catch {
      continue;
    }
    if (count === 1) {
      const kind = await detectKind(locator);
      return { ok: true, locator, kind, strategy };
    }
    if (count > 1 && ambiguousCandidates === null) {
      // Record candidate texts for the first ambiguous strategy, but keep
      // trying more specific strategies before giving up.
      ambiguousCandidates = await collectCandidateTexts(locator, 5);
    }
  }

  if (ambiguousCandidates && ambiguousCandidates.length > 0) {
    return {
      ok: false,
      toolResult: {
        success: false,
        error: `Ambiguous target — ${ambiguousCandidates.length} elements matched.`,
        output: {
          ok: false,
          errorCode: "AMBIGUOUS_MATCH",
          candidates: ambiguousCandidates.map((text) => ({ text })),
          suggestedNextAction: "multiple elements match; provide a more specific ref or choose a candidate",
        },
      },
    };
  }

  return {
    ok: false,
    toolResult: {
      success: false,
      error: `No element matched descriptor ${JSON.stringify(desc)}.`,
      output: { ok: false, errorCode: "VALUE_NOT_COMMITTED", reason: "no match" },
    },
  };
}

async function detectKind(locator: Locator): Promise<ElementKind> {
  try {
    return await locator.evaluate((el: Element) => {
      const tag = el.tagName.toLowerCase();
      const role = (el.getAttribute("role") || "").toLowerCase();
      if (tag === "select") return "select";
      if (tag === "textarea") return "textarea";
      if (tag === "input") {
        const t = (el.getAttribute("type") || "text").toLowerCase();
        if (t === "checkbox") return "checkbox";
        if (t === "radio") return "radio";
        if (t === "submit" || t === "button") return "button";
        return "text";
      }
      if (role === "checkbox") return "checkbox";
      if (role === "radio") return "radio";
      if (role === "button") return "button";
      if (role === "combobox" || role === "listbox") return "select";
      if ((el as HTMLElement).isContentEditable) return "contenteditable";
      if (tag === "button" || tag === "a") return "button";
      return "other";
    }) as ElementKind;
  } catch {
    return "other";
  }
}

async function collectCandidateTexts(locator: Locator, max: number): Promise<string[]> {
  const out: string[] = [];
  const count = Math.min(await locator.count().catch(() => 0), max);
  for (let i = 0; i < count; i++) {
    const t = (await locator.nth(i).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    out.push(t || `(element ${i + 1})`);
  }
  return out;
}

/** Map a keyboard chord (e.g. "ctrl+a", "Escape", "Enter") to Playwright key syntax. */
export function mapKeyChord(text: string): string {
  return text
    .trim()
    .split("+")
    .map((part) => {
      const p = part.trim().toLowerCase();
      const MAP: Record<string, string> = {
        ctrl: "Control",
        control: "Control",
        cmd: "Meta",
        meta: "Meta",
        win: "Meta",
        windows: "Meta",
        alt: "Alt",
        option: "Alt",
        shift: "Shift",
        enter: "Enter",
        return: "Enter",
        esc: "Escape",
        escape: "Escape",
        tab: "Tab",
        backspace: "Backspace",
        delete: "Delete",
        space: "Space",
        up: "ArrowUp",
        down: "ArrowDown",
        left: "ArrowLeft",
        right: "ArrowRight",
      };
      if (MAP[p]) return MAP[p];
      // Single character keys pass through as-is (a, b, 1, +)
      return part.trim().length === 1 ? part.trim() : capitalize(part.trim());
    })
    .join("+");
}

function capitalize(s: string): string {
  return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}

function cssEscape(s: string): string {
  return s.replace(/"/g, '\\"');
}
