/**
 * Widget Evidence Collector
 *
 * Collects a compact WidgetEvidence packet for a single field using a hybrid
 * approach:
 *   - Playwright locators for standard attributes (role, aria-*, visibility)
 *   - A focused page.evaluate() for platform-specific data-uxi-* /
 *     data-automation-* attributes that Playwright doesn't natively expose
 *
 * The evidence packet is the input for the rules-based classifier
 * (widget-classifier.ts). It is never sent to an LLM unless the classifier
 * returns "unknown".
 *
 * Timeout-bounded: never blocks more than 2s per field.
 */
import type { Page, Locator } from "playwright-core";
import type { WidgetEvidence } from "../browser-agent/types.js";
import type { PlatformWidgetConfig } from "./platform-configs/types.js";
/**
 * Collect widget evidence for a single field/trigger element.
 *
 * @param page          Live Playwright page
 * @param fieldLocator  Locator for the field/trigger element
 * @param fieldLabel    Human-readable field label
 * @param fieldIntent   WorkdayFieldIntent if known
 * @param config        Platform-specific selector config (optional)
 */
export declare function collectWidgetEvidence(page: Page, fieldLocator: Locator, fieldLabel: string, fieldIntent?: string, config?: PlatformWidgetConfig): Promise<WidgetEvidence>;
