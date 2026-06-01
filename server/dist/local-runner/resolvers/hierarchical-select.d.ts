/**
 * Hierarchical Select Resolver
 *
 * Generic resolver for nested/hierarchical dropdown menus. Navigates parent→leaf
 * option paths using stable data attributes (never hashed CSS classes).
 *
 * Works across Workday, Greenhouse, and any platform with parent/leaf hierarchy.
 * Also works as a flat_select when the option path has only one element.
 *
 * Algorithm:
 *   1. Open field
 *   2. Search/filter if search input available
 *   3. Type desired value, press Enter if schema says requiresEnter
 *   4. Wait for state to settle
 *   5. If leaf visible → click it
 *   6. If only parents visible → navigate parent→submenu→leaf
 *   7. Verify committed value
 *   8. Return structured blocker on failure
 */
import type { Page, Locator } from "playwright-core";
import type { WidgetResolverResult } from "../widget-resolver.js";
import type { PlatformWidgetConfig } from "../platform-configs/types.js";
import type { WidgetSchemaStore } from "../widget-schema-store.js";
import type { WorkdayFieldIntent } from "../../browser-agent/types.js";
export interface HierarchicalSelectOpts {
    page: Page;
    fieldLocator: Locator;
    desiredValue: string;
    parentHints: string[];
    config: PlatformWidgetConfig;
    intent?: WorkdayFieldIntent | "other";
    schemaStore?: WidgetSchemaStore;
    actionTimeoutMs?: number;
}
/**
 * Navigate a hierarchical (or flat) select dropdown to select an option.
 *
 * For a flat path like ["LinkedIn"], clicks the leaf directly.
 * For a nested path like ["Job Board", "Indeed"], clicks parent, waits
 * for submenu, then clicks the leaf.
 */
export declare function resolveHierarchicalSelect(opts: HierarchicalSelectOpts): Promise<WidgetResolverResult>;
