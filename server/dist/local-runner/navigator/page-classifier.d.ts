/**
 * Page Classifier — hybrid DOM-first + vision-fallback perception for the
 * autopilot navigator.
 *
 * `classifyPageDom` is a PURE function over an ActiveLayer: ordered,
 * most-specific-first rules return a PageType + confidence + reason. It reuses
 * the existing `detectPlatform` and the orchestrator's `isAuthGate` /
 * `isApplicationComplete` predicates so behavior never drifts from the Actor.
 *
 * `classifyPage` adds a screenshot + vision-LLM fallback (qwen3-vl) ONLY when
 * the DOM confidence is below a threshold — this keeps cost down (vision is
 * used sparingly) while still "understanding any UI".
 */
import type { ActiveLayer } from "../../browser-agent/types.js";
import type { CallLLMParams } from "../../llm/client.js";
export type PageType = "aggregator-listing" | "github-job-repo" | "ats-form" | "login" | "signup" | "captcha" | "confirmation" | "unknown";
export interface PageClassification {
    type: PageType;
    /** 0..1 — DOM rules emit 0.9+ for strong signals, 0.7 for heuristics. */
    confidence: number;
    reason: string;
    usedVision: boolean;
}
/** Below this DOM confidence, `classifyPage` consults the vision model. */
export declare const VISION_FALLBACK_THRESHOLD = 0.6;
/** True when the page shows a CAPTCHA / human-verification challenge. */
export declare function hasCaptchaSignal(layer: ActiveLayer): boolean;
/**
 * Pure DOM classification. Ordered most-specific-first so a page that matches
 * several weak signals is still labeled by its strongest one.
 */
export declare function classifyPageDom(layer: ActiveLayer): PageClassification;
type CallLLMFn = (params: CallLLMParams) => Promise<{
    content: Array<{
        type: string;
        text?: string;
    }>;
}>;
export interface ClassifyDeps {
    callLLM: CallLLMFn;
    /** routing.navigatorVisionModel */
    visionModel: string;
    /** Capture a JPEG screenshot of the current page; returns base64 or undefined. */
    screenshot: () => Promise<string | undefined>;
    onPayload?: (event: Record<string, any>) => void;
}
/**
 * Hybrid classification: DOM-first, then a screenshot + vision-LLM fallback
 * when DOM confidence is low. Vision is skipped (and the DOM result returned
 * as-is) when the configured vision model can't accept images.
 */
export declare function classifyPage(layer: ActiveLayer, deps: ClassifyDeps): Promise<PageClassification>;
export {};
