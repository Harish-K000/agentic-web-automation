/**
 * Stub Resolver
 *
 * Returns a structured UNKNOWN_WIDGET_PATTERN blocker for widget types
 * that are classified but do not yet have a full resolver implementation.
 *
 * Stub-resolved types: masked_text, date, iframe_field, shadow_field,
 * overlay_modal, progressive_disclosure, captcha_blocker, unknown.
 */
import type { WidgetResolverResult } from "../widget-resolver.js";
import type { WidgetType } from "../../browser-agent/types.js";
/**
 * Return a structured blocker for unimplemented widget types.
 * The caller (dispatcher) will optionally forward this to the LLM
 * fallback for unknown widgets.
 */
export declare function resolveStub(widgetType: WidgetType, fieldLabel: string, reason: string): WidgetResolverResult;
