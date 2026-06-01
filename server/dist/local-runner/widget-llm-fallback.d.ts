/**
 * Widget LLM Fallback
 *
 * Only invoked when the rules-based classifier returns "unknown".
 * Sends a compact widget evidence packet to the LLM and asks for:
 *   - widget type classification
 *   - action plan
 *   - confidence score
 *
 * If confidence ≥ 0.7: returns the classification for deterministic execution.
 * If confidence < 0.7: returns an UNKNOWN_WIDGET_PATTERN blocker.
 *
 * The LLM never receives the full page — only the widget-level evidence.
 */
import type { WidgetEvidence, WidgetClassification, WidgetType } from "../browser-agent/types.js";
export interface LlmWidgetResponse {
    widgetType: WidgetType;
    actionPlan: {
        type: string;
        path?: string[];
        requiresSearch?: boolean;
        requiresEnter?: boolean;
        waitFor?: string;
        verifyBy?: string;
    };
    confidence: number;
    reason: string;
}
export interface LlmWidgetFallbackResult {
    classification: WidgetClassification;
    actionPlan?: LlmWidgetResponse["actionPlan"];
}
export declare function buildWidgetClassificationPrompt(evidence: WidgetEvidence): string;
/**
 * Parse the LLM response text into a structured result.
 * Returns null if parsing fails or the response is invalid.
 */
export declare function parseLlmWidgetResponse(text: string): LlmWidgetFallbackResult | null;
/**
 * Determine whether the LLM classification is confident enough to act on.
 */
export declare function isConfidentClassification(result: LlmWidgetFallbackResult): boolean;
