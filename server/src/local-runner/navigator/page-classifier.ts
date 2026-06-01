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
import { detectPlatform } from "../../browser-agent/adapters/platform-detect.js";
import { isAuthGate, isApplicationComplete } from "../../browser-agent/orchestrator.js";
import type { CallLLMParams, ContentBlock, Message } from "../../llm/client.js";
import { supportsVisionForModel } from "../model-router.js";

export type PageType =
  | "aggregator-listing"
  | "github-job-repo"
  | "ats-form"
  | "login"
  | "signup"
  | "captcha"
  | "confirmation"
  | "unknown";

export interface PageClassification {
  type: PageType;
  /** 0..1 — DOM rules emit 0.9+ for strong signals, 0.7 for heuristics. */
  confidence: number;
  reason: string;
  usedVision: boolean;
}

/** Below this DOM confidence, `classifyPage` consults the vision model. */
export const VISION_FALLBACK_THRESHOLD = 0.6;

/** Hosts whose listing pages redirect to a company ATS via an external apply link. */
const AGGREGATOR_HOSTS = ["jobright.ai", "simplify.jobs", "app.simplify.jobs"];

/**
 * Page-level CAPTCHA signal. Kept in sync with the per-widget rule in
 * `widget-classifier.ts` and the field rule in `safety-policy.ts`.
 */
const CAPTCHA_RE = /captcha|recaptcha|hcaptcha|i'?m not a robot|verify you'?re human|cloudflare|turnstile/i;

const SIGNUP_VERB_RE = /create account|create your account|sign up|register|get started/i;
const LOGIN_VERB_RE = /sign in|log in|login/i;
const PASSWORD_LABEL_RE = /password|passcode/i;
const CONFIRM_PASSWORD_RE = /confirm|re-?enter|repeat|verify.*password|new password/i;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return (url || "").toLowerCase();
  }
}

function layerText(layer: ActiveLayer): string {
  const fieldLabels = layer.fields.map((f) => f.label).join(" ");
  const buttonLabels = layer.buttons.map((b) => b.label).join(" ");
  return `${layer.title} ${layer.stepTitle ?? ""} ${fieldLabels} ${buttonLabels} ${layer.rawDom?.slice(0, 1500) ?? ""}`;
}

function passwordFields(layer: ActiveLayer): typeof layer.fields {
  return layer.fields.filter(
    (f) => f.type === "password" || PASSWORD_LABEL_RE.test(f.label)
  );
}

/** True when the page shows a CAPTCHA / human-verification challenge. */
export function hasCaptchaSignal(layer: ActiveLayer): boolean {
  return CAPTCHA_RE.test(layerText(layer));
}

/**
 * Pure DOM classification. Ordered most-specific-first so a page that matches
 * several weak signals is still labeled by its strongest one.
 */
export function classifyPageDom(layer: ActiveLayer): PageClassification {
  const url = layer.url || "";
  const host = hostOf(url);
  const text = layerText(layer);

  // 1. CAPTCHA — highest priority: never proceed past a human-verification gate.
  if (CAPTCHA_RE.test(text)) {
    return { type: "captcha", confidence: 0.95, reason: "captcha/human-verification signal in page", usedVision: false };
  }

  // 2. GitHub job repo (e.g. SimplifyJobs/New-Grad-Positions) — a markdown table of roles.
  if (host === "github.com" || host.endsWith(".github.com")) {
    if (/new-grad-positions|new grad|internship|\bjobs?\b|positions/i.test(url + " " + layer.title)) {
      return { type: "github-job-repo", confidence: 0.9, reason: "github.com job-listing repository", usedVision: false };
    }
  }

  // 3. Aggregator listing — known host, or an external "Apply" anchor beside a posting.
  if (AGGREGATOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    return { type: "aggregator-listing", confidence: 0.9, reason: `aggregator host ${host}`, usedVision: false };
  }

  // 4. Confirmation — application submitted/received (reuses orchestrator predicate).
  if (isApplicationComplete(layer)) {
    return { type: "confirmation", confidence: 0.92, reason: "application-complete signal", usedVision: false };
  }

  // 5/6. Auth pages. isAuthGate covers both; disambiguate signup vs login.
  const pwFields = passwordFields(layer);
  const hasConfirmPassword =
    layer.fields.some((f) => CONFIRM_PASSWORD_RE.test(f.label)) || pwFields.length >= 2;
  const signupVerb = SIGNUP_VERB_RE.test(text);
  const loginVerb = LOGIN_VERB_RE.test(text);

  if (isAuthGate(layer) || pwFields.length > 0) {
    // Signup signals: confirm-password field, or a create-account verb without a
    // dominant sign-in verb, or name+password collection.
    if (hasConfirmPassword || (signupVerb && !loginVerb)) {
      return { type: "signup", confidence: hasConfirmPassword ? 0.85 : 0.7, reason: "account-creation signals (confirm password / create-account verb)", usedVision: false };
    }
    if (loginVerb || pwFields.length === 1) {
      return { type: "login", confidence: 0.8, reason: "single-password sign-in gate", usedVision: false };
    }
    // Auth gate detected but ambiguous direction.
    return { type: "login", confidence: 0.55, reason: "auth gate, direction ambiguous", usedVision: false };
  }

  // 7. ATS application form — known platform, or several required fields present.
  const platform = detectPlatform(url, layer.rawDom ?? "");
  const requiredCount = layer.requiredMissing + layer.requiredFilled;
  if (platform !== "generic") {
    return { type: "ats-form", confidence: 0.85, reason: `known ATS platform: ${platform}`, usedVision: false };
  }
  if (requiredCount >= 3 || layer.fields.length >= 3) {
    return { type: "ats-form", confidence: 0.65, reason: `${requiredCount} required / ${layer.fields.length} fields present`, usedVision: false };
  }

  // 8. Unknown — let the navigator take a bounded reasoning step (and trigger vision).
  return { type: "unknown", confidence: 0.3, reason: "no strong DOM signal", usedVision: false };
}

// ---------------------------------------------------------------------------
// Vision fallback
// ---------------------------------------------------------------------------

type CallLLMFn = (params: CallLLMParams) => Promise<{ content: Array<{ type: string; text?: string }> }>;

export interface ClassifyDeps {
  callLLM: CallLLMFn;
  /** routing.navigatorVisionModel */
  visionModel: string;
  /** Capture a JPEG screenshot of the current page; returns base64 or undefined. */
  screenshot: () => Promise<string | undefined>;
  onPayload?: (event: Record<string, any>) => void;
}

const PAGE_TYPES: PageType[] = [
  "aggregator-listing", "github-job-repo", "ats-form", "login", "signup", "captcha", "confirmation", "unknown",
];

function buildVisionPrompt(layer: ActiveLayer): string {
  const fields = layer.fields.slice(0, 25).map((f) => `- ${f.label} (${f.type})`).join("\n");
  const buttons = layer.buttons.slice(0, 25).map((b) => b.label).join(", ");
  return [
    "Classify this web page for an autonomous job-application agent.",
    `URL: ${layer.url}`,
    `Title: ${layer.title}`,
    `Visible fields:\n${fields || "(none)"}`,
    `Buttons: ${buttons || "(none)"}`,
    "",
    "Reply with ONLY one of these exact labels (no other text):",
    PAGE_TYPES.join(" | "),
    "",
    "Definitions: aggregator-listing = a job board listing that links out to a company application; " +
      "github-job-repo = a GitHub page listing many jobs; ats-form = an actual application form to fill; " +
      "login = sign in to an existing account; signup = create a new account; captcha = human-verification challenge; " +
      "confirmation = application submitted/received; unknown = none of the above.",
  ].join("\n");
}

function parsePageType(text: string): PageType | null {
  const t = (text || "").toLowerCase();
  // Prefer the most specific match present in the reply.
  for (const pt of PAGE_TYPES) {
    if (t.includes(pt)) return pt;
  }
  return null;
}

/**
 * Hybrid classification: DOM-first, then a screenshot + vision-LLM fallback
 * when DOM confidence is low. Vision is skipped (and the DOM result returned
 * as-is) when the configured vision model can't accept images.
 */
export async function classifyPage(layer: ActiveLayer, deps: ClassifyDeps): Promise<PageClassification> {
  const dom = classifyPageDom(layer);
  if (dom.confidence >= VISION_FALLBACK_THRESHOLD) return dom;
  if (!supportsVisionForModel(deps.visionModel)) return dom;

  let shot: string | undefined;
  try {
    shot = await deps.screenshot();
  } catch {
    return dom;
  }
  if (!shot) return dom;

  const content: ContentBlock[] = [
    { type: "text", text: buildVisionPrompt(layer) },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: shot } },
  ];
  const messages: Message[] = [{ role: "user", content }];

  try {
    const resp = await deps.callLLM({
      messages,
      system: [{ type: "text", text: "You are a precise web-page classifier. Reply with exactly one label." }],
      tools: [],
      model: deps.visionModel,
      maxTokens: 16,
    } as CallLLMParams);
    const text = resp.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join(" ").trim();
    const parsed = parsePageType(text);
    deps.onPayload?.({ type: "navigator_vision_classify", domType: dom.type, domConfidence: dom.confidence, visionType: parsed, raw: text.slice(0, 40) });
    if (parsed) {
      return { type: parsed, confidence: 0.75, reason: `vision fallback (DOM was '${dom.type}'@${dom.confidence})`, usedVision: true };
    }
  } catch (err: any) {
    deps.onPayload?.({ type: "navigator_vision_error", message: err?.message });
  }
  return dom;
}
