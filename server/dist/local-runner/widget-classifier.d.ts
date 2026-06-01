/**
 * Widget Classifier
 *
 * Rules-based classifier that categorizes a widget into one of 17 types
 * using a compact WidgetEvidence packet. Pure function — no I/O, no browser
 * access, fully unit-testable.
 *
 * Classification order matters: more specific types are checked first so
 * that e.g. a virtualized hierarchical list is classified as hierarchical
 * (not just virtualized).
 *
 * When no rule matches → returns "unknown" with confidence 0.0.
 * The caller (widget dispatcher) can then optionally send the evidence
 * to the LLM for classification.
 */
import type { WidgetEvidence, WidgetClassification } from "../browser-agent/types.js";
/**
 * Classify a widget from its evidence packet.
 * Returns the most specific matching type with a confidence score.
 */
export declare function classifyWidget(evidence: WidgetEvidence): WidgetClassification;
