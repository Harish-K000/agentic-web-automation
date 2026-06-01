/**
 * Playwright-native snapshot
 *
 * Uses Playwright's ARIA/accessibility-oriented APIs to extract interactive
 * elements from a live page without dumping raw DOM text to the LLM.
 *
 * Strategy:
 *   1. Overlay detection via the shared JS probe (same as active-snapshot).
 *      When an overlay is active, all queries scope to the overlay root.
 *   2. Role-based element collection via page.getByRole() for fields and
 *      buttons — this is Playwright's recommended approach and it honours
 *      ARIA semantics including shadow DOM piercing for OPEN roots.
 *   3. page.accessibility.snapshot() is used as an augmentation layer to
 *      improve label quality for elements whose textContent is sparse. This
 *      API is deprecated in newer Playwright but still widely available and
 *      more correct than textContent for ARIA-labelled elements.
 *   4. Each element is stamped with data-hanzi-id via page.evaluate so that
 *      downstream tools (playwright-locator, element-resolver) can resolve
 *      the ref back to a live DOM node.
 *
 * Returns the same ActiveLayer type as active-snapshot.ts so the orchestrator
 * can use either strategy interchangeably.
 */
import type { Page } from "playwright-core";
import type { ActiveLayer } from "../browser-agent/types.js";
/**
 * Build a snapshot using Playwright ARIA/role locators.
 *
 * @param page      Live Playwright Page
 * @param rootSel   Optional CSS selector to restrict extraction (rarely needed;
 *                  overlay detection will override this when an overlay is active)
 */
export declare function buildPlaywrightSnapshot(page: Page, rootSel?: string): Promise<ActiveLayer>;
