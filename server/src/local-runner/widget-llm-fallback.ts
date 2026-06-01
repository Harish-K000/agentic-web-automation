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

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

export function buildWidgetClassificationPrompt(evidence: WidgetEvidence): string {
  return [
    "You are a WIDGET CLASSIFIER for web automation. Given the following evidence",
    "about a single UI widget, classify its type and suggest an interaction plan.",
    "",
    "EVIDENCE:",
    JSON.stringify(evidence, null, 2),
    "",
    "Respond with ONLY a JSON object:",
    "{",
    '  "widgetType": "text|masked_text|date|flat_select|remote_search_select|hierarchical_select|virtualized_select|multi_select_chips|radio_group|checkbox_group|file_upload|iframe_field|shadow_field|overlay_modal|progressive_disclosure|captcha_blocker|unknown",',
    '  "actionPlan": {',
    '    "type": "fill_text|select_option|select_option_path|remote_search_select|...",',
    '    "path": ["parent", "leaf"],',
    '    "requiresSearch": true,',
    '    "requiresEnter": true,',
    '    "waitFor": "backButton|optionSetChanged|...",',
    '    "verifyBy": "selectedChipOrInputValue"',
    "  },",
    '  "confidence": 0.0,',
    '  "reason": "..."',
    "}",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Response parser
// ---------------------------------------------------------------------------

const VALID_WIDGET_TYPES = new Set<WidgetType>([
  "text", "masked_text", "date",
  "flat_select", "remote_search_select", "hierarchical_select",
  "virtualized_select", "multi_select_chips",
  "radio_group", "checkbox_group",
  "file_upload", "iframe_field", "shadow_field",
  "overlay_modal", "progressive_disclosure",
  "captcha_blocker", "unknown",
]);

/**
 * Parse the LLM response text into a structured result.
 * Returns null if parsing fails or the response is invalid.
 */
export function parseLlmWidgetResponse(text: string): LlmWidgetFallbackResult | null {
  try {
    // Strip code fences
    const cleaned = text.replace(/```(?:json)?/gi, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;

    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as LlmWidgetResponse;

    if (!parsed.widgetType || !VALID_WIDGET_TYPES.has(parsed.widgetType)) {
      return null;
    }

    const confidence = typeof parsed.confidence === "number"
      ? Math.max(0, Math.min(1, parsed.confidence))
      : 0;

    return {
      classification: {
        widgetType: parsed.widgetType,
        confidence,
        reason: parsed.reason ?? "LLM classification",
      },
      actionPlan: parsed.actionPlan,
    };
  } catch {
    return null;
  }
}

/**
 * Determine whether the LLM classification is confident enough to act on.
 */
export function isConfidentClassification(result: LlmWidgetFallbackResult): boolean {
  return result.classification.confidence >= 0.7;
}
