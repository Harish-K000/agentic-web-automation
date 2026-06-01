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
export type ResolveResult = {
    ok: true;
    locator: Locator;
    kind: ElementKind;
    strategy: string;
} | {
    ok: false;
    toolResult: LowLevelToolResult;
};
export type ElementKind = "text" | "textarea" | "select" | "checkbox" | "radio" | "button" | "contenteditable" | "other";
/**
 * Build an ordered list of candidate locator strategies from a descriptor.
 * Pure — unit-testable without a browser. Returns [{strategy, build(page)}].
 */
export declare function buildStrategies(desc: RefDescriptor): Array<{
    strategy: string;
    make: (page: Page) => Locator;
}>;
/**
 * Resolve a descriptor to a single actionable locator. Tries strategies in
 * priority order; the first strategy that matches exactly one element wins.
 * If a strategy matches multiple elements and no later strategy resolves to
 * one, returns an AMBIGUOUS_MATCH blocker with candidates.
 */
export declare function resolveLocator(page: Page, desc: RefDescriptor): Promise<ResolveResult>;
/** Map a keyboard chord (e.g. "ctrl+a", "Escape", "Enter") to Playwright key syntax. */
export declare function mapKeyChord(text: string): string;
