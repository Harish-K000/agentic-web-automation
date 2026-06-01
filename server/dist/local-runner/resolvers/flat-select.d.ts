/**
 * Flat Select Resolver
 *
 * Simple dropdown resolver: open, optionally search/filter, click the best
 * matching visible option, verify the committed value.
 *
 * Used when the classifier determines the widget is a flat_select (no hierarchy,
 * not virtualized, no remote search needed).
 */
import type { Page, Locator } from "playwright-core";
import type { WidgetResolverResult } from "../widget-resolver.js";
import type { PlatformWidgetConfig } from "../platform-configs/types.js";
import type { WorkdayFieldIntent } from "../../browser-agent/types.js";
export interface FlatSelectOpts {
    page: Page;
    fieldLocator: Locator;
    desiredValue: string;
    config: PlatformWidgetConfig;
    intent?: WorkdayFieldIntent | "other";
    actionTimeoutMs?: number;
}
export declare function resolveFlatSelect(opts: FlatSelectOpts): Promise<WidgetResolverResult>;
