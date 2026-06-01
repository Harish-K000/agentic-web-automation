/**
 * Set-of-Mark (SoM) vision repair — local Playwright runner ONLY.
 *
 * This is the optional "SOTA" layer that runs ONLY when deterministic
 * perception/action fails or is ambiguous (see SOM_TRIGGER_BLOCKERS). It marks
 * the visible interactive elements with numbers, asks the model to pick a mark
 * (vision screenshot when supported, else a numbered structured page map), then
 * executes a single deterministic Playwright action against that mark.
 *
 * It NEVER:
 *   - replaces recipe replay,
 *   - runs before the active snapshot / widget resolver,
 *   - exposes low-level page-read tools, CSS-selector guessing, or arbitrary JS,
 *   - lets the model invent selectors (it may only choose a real mark id).
 *
 * Loop guard: at most ONE attempt per failed action, THREE per page, with
 * negative memory so a mark that already failed for a blocker is not retried.
 */

import { jsonrepair } from "jsonrepair";
import type { Page } from "playwright-core";
import type { BlockerInfo } from "../browser-agent/types.js";
import type { SomMark } from "./som-overlay.js";
import { callLLM, getActiveCapabilities, type CallLLMParams, type Message, type ContentBlock } from "../llm/client.js";

// ---------------------------------------------------------------------------
// Decision contract
// ---------------------------------------------------------------------------

export type SomDecisionKind = "click_mark" | "type_mark" | "press_key" | "dismiss_overlay" | "cannot_decide";

export interface SomDecision {
  decision: SomDecisionKind;
  mark: number | null;
  text: string | null;
  key: string | null;
  reason: string;
}

export interface SomBrainInput {
  task: string;
  failedAction: string;
  blocker: BlockerInfo;
  snapshotSummary: Record<string, any>;
  marks: SomMark[];
  /** Present only when a vision model will consume it. */
  screenshotBase64?: string;
  visionSupported: boolean;
}

export interface SomBrain {
  decide(input: SomBrainInput): Promise<SomDecision>;
}

/** Deterministic Playwright execution of a validated decision. */
export interface SomExecutor {
  run(decision: SomDecision, marks: SomMark[]): Promise<{ ok: boolean; detail?: string }>;
}

// ---------------------------------------------------------------------------
// Trigger policy
// ---------------------------------------------------------------------------

export const SOM_TRIGGER_BLOCKERS = new Set<string>([
  "WIDGET_NOT_CLICKABLE",
  "AMBIGUOUS_CHOICE",
  "AMBIGUOUS_MATCH",
  "VALUE_NOT_COMMITTED",
  "OVERLAY_BLOCKING",
  "OVERLAY_BLOCKED",
  "USER_INPUT_REQUIRED",
]);

export function isSomTriggerBlocker(code: string | undefined): boolean {
  return !!code && SOM_TRIGGER_BLOCKERS.has(code);
}

// ---------------------------------------------------------------------------
// Loop guard + negative memory
// ---------------------------------------------------------------------------

export class SomGuard {
  private pageAttempts = 0;
  private actionTried = new Set<string>();
  private failedMarks = new Set<string>(); // `${blocker}:${mark}`

  constructor(private readonly maxPerPage = 3) {}

  /** May we attempt SoM for this failed action right now? */
  canAttempt(actionKey: string): boolean {
    return this.pageAttempts < this.maxPerPage && !this.actionTried.has(actionKey);
  }

  recordAttempt(actionKey: string): void {
    this.pageAttempts += 1;
    this.actionTried.add(actionKey);
  }

  markFailed(blocker: string, mark: number | null): void {
    if (mark != null) this.failedMarks.add(`${blocker}:${mark}`);
  }

  hasMarkFailed(blocker: string, mark: number | null): boolean {
    return mark != null && this.failedMarks.has(`${blocker}:${mark}`);
  }

  get attempts(): number {
    return this.pageAttempts;
  }
}

// ---------------------------------------------------------------------------
// Decision parsing / validation
// ---------------------------------------------------------------------------

const VALID_DECISIONS: SomDecisionKind[] = ["click_mark", "type_mark", "press_key", "dismiss_overlay", "cannot_decide"];

/** Parse a model response into a strict SomDecision. Throws on no JSON. */
export function parseSomDecision(text: string): SomDecision {
  const fenced = text.replace(/```(?:json)?/gi, "").trim();
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  const candidate = start >= 0 && end > start ? fenced.slice(start, end + 1) : fenced;
  const obj = JSON.parse(jsonrepair(candidate));
  const decision: SomDecisionKind = VALID_DECISIONS.includes(obj.decision) ? obj.decision : "cannot_decide";
  return {
    decision,
    mark: typeof obj.mark === "number" ? obj.mark : null,
    text: typeof obj.text === "string" ? obj.text : null,
    key: typeof obj.key === "string" ? obj.key : null,
    reason: typeof obj.reason === "string" ? obj.reason : "",
  };
}

/** Validate a decision against the REAL marks — the model may only pick a real id. */
export function validateDecision(
  decision: SomDecision,
  marks: SomMark[]
): { ok: boolean; error?: string } {
  if (decision.decision === "cannot_decide") return { ok: false, error: "model could not decide" };
  if (decision.decision === "press_key") {
    if (!decision.key) return { ok: false, error: "press_key requires a key" };
    return { ok: true };
  }
  if (decision.decision === "dismiss_overlay") return { ok: true }; // mark optional (Escape default)

  // click_mark / type_mark require a real mark id.
  if (decision.mark == null) return { ok: false, error: `${decision.decision} requires a mark id` };
  if (!marks.some((m) => m.id === decision.mark)) {
    return { ok: false, error: `mark ${decision.mark} does not exist (valid: ${marks.map((m) => m.id).join(",")})` };
  }
  if (decision.decision === "type_mark" && (decision.text == null || decision.text === "")) {
    return { ok: false, error: "type_mark requires text" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Repair orchestration
// ---------------------------------------------------------------------------

export interface SomRepairInput {
  task: string;
  failedAction: string;
  blocker: BlockerInfo;
  actionKey: string;
  snapshotSummary: Record<string, any>;
  guard: SomGuard;
  visionSupported: boolean;
  generateMarks: () => Promise<{ marks: SomMark[]; screenshotBase64?: string; cleanup: () => Promise<void> }>;
  brain: SomBrain;
  executor: SomExecutor;
  /** Returns true if the failed field/action verifiably changed afterwards. */
  verifyChanged: () => Promise<boolean>;
  onPayload?: (event: Record<string, any>) => void;
  onMarks?: (marks: SomMark[]) => void;
  onScreenshot?: (base64: string) => Promise<void> | void;
  onLive?: (patch: { somRepairAttempts: number; lastSomDecision?: string; lastSomBlocker?: string }) => void;
}

export interface SomRepairResult {
  ok: boolean;
  changed: boolean;
  decision?: SomDecision;
  blocker?: BlockerInfo;
}

/**
 * Attempt a single SoM repair for a failed action. Always cleans up overlays.
 */
export async function attemptSomRepair(input: SomRepairInput): Promise<SomRepairResult> {
  const { guard, blocker, actionKey } = input;
  const blockerCode = blocker.errorCode;

  if (!guard.canAttempt(actionKey)) {
    return { ok: false, changed: false, blocker: { errorCode: "LOOP_GUARD_STOPPED", message: "SoM repair budget exhausted for this action/page." } };
  }
  guard.recordAttempt(actionKey);

  const { marks, screenshotBase64, cleanup } = await input.generateMarks();
  // Cleanup must run exactly once. We run it AFTER the action commits but
  // BEFORE verifyChanged() so the SoM overlay (a full-screen high-z element)
  // cannot be mistaken for the page's active overlay during verification.
  let cleanupDone = false;
  const cleanupOnce = async () => {
    if (cleanupDone) return;
    cleanupDone = true;
    await cleanup();
  };

  let decision: SomDecision | undefined;
  try {
    input.onMarks?.(marks);
    if (screenshotBase64) await input.onScreenshot?.(screenshotBase64);

    decision = await input.brain.decide({
      task: input.task,
      failedAction: input.failedAction,
      blocker,
      snapshotSummary: input.snapshotSummary,
      marks,
      screenshotBase64: input.visionSupported ? screenshotBase64 : undefined,
      visionSupported: input.visionSupported,
    });

    input.onPayload?.({
      type: "som_repair_decision",
      blocker: blockerCode,
      decision: decision.decision,
      mark: decision.mark,
      reason: decision.reason,
      screenshotIncluded: input.visionSupported && !!screenshotBase64,
      markCount: marks.length,
    });
    input.onLive?.({ somRepairAttempts: guard.attempts, lastSomDecision: decision.decision, lastSomBlocker: blockerCode });

    const v = validateDecision(decision, marks);
    if (!v.ok) {
      return { ok: false, changed: false, decision, blocker: { errorCode: "USER_INPUT_REQUIRED", message: `SoM decision invalid: ${v.error}` } };
    }

    // Negative memory: do not retry a mark that already failed for this blocker.
    if (guard.hasMarkFailed(blockerCode, decision.mark)) {
      return { ok: false, changed: false, decision, blocker: { errorCode: "LOOP_GUARD_STOPPED", message: `Mark ${decision.mark} already failed for ${blockerCode}.` } };
    }

    // Execute the action while the marks/overlay still exist.
    const exec = await input.executor.run(decision, marks);
    if (!exec.ok) {
      guard.markFailed(blockerCode, decision.mark);
      input.onPayload?.({ type: "som_repair_exec_failed", blocker: blockerCode, mark: decision.mark, detail: exec.detail });
      return { ok: false, changed: false, decision, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: `SoM action did not execute: ${exec.detail ?? "unknown"}` } };
    }

    // Remove the SoM overlay + data-ai-mark BEFORE verifying, so verification
    // inspects the REAL page, not the SoM overlay.
    await cleanupOnce();

    // A verifyChanged() throw becomes a STRUCTURED failure (with logged detail),
    // never a rejected promise — the recipe executor gets a normal failed result.
    let changed = false;
    try {
      changed = await input.verifyChanged();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      input.onPayload?.({ type: "som_repair_verify_failed", blocker: blockerCode, mark: decision.mark, detail });
      guard.markFailed(blockerCode, decision.mark);
      return {
        ok: false,
        changed: false,
        decision,
        blocker: { errorCode: "VALUE_NOT_COMMITTED", message: `SoM verification failed: ${detail}` },
      };
    }
    if (!changed) {
      guard.markFailed(blockerCode, decision.mark);
      input.onPayload?.({ type: "som_repair_no_change", blocker: blockerCode, mark: decision.mark });
      return { ok: false, changed: false, decision, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "SoM action did not change page state." } };
    }

    input.onPayload?.({ type: "som_repair_success", blocker: blockerCode, mark: decision.mark, decision: decision.decision });
    return { ok: true, changed: true, decision };
  } finally {
    // ALWAYS remove overlay + marks (idempotent — no-op if already cleaned).
    await cleanupOnce();
  }
}

// ---------------------------------------------------------------------------
// Default Playwright executor
// ---------------------------------------------------------------------------

export function createPlaywrightSomExecutor(page: Page, timeoutMs = 4000): SomExecutor {
  return {
    async run(decision, marks): Promise<{ ok: boolean; detail?: string }> {
      try {
        if (decision.decision === "press_key") {
          await page.keyboard.press(decision.key!);
          return { ok: true };
        }
        if (decision.decision === "dismiss_overlay") {
          await page.keyboard.press("Escape").catch(() => {});
          if (decision.mark != null) {
            const m = marks.find((x) => x.id === decision.mark);
            if (m) {
              const h = await page.locator(m.ref).elementHandle({ timeout: timeoutMs }).catch(() => null);
              if (h) { await h.click({ timeout: timeoutMs }).catch(() => {}); await h.dispose(); }
            }
          }
          return { ok: true };
        }

        const mark = marks.find((x) => x.id === decision.mark);
        if (!mark) return { ok: false, detail: `mark ${decision.mark} not found` };

        // Resolve a STABLE ElementHandle BEFORE any cleanup can strip the
        // data-ai-mark attribute. The handle stays valid even after the marks
        // are removed, so the awaited action below is race-free.
        const handle = await page.locator(mark.ref).elementHandle({ timeout: timeoutMs }).catch(() => null);
        if (!handle) return { ok: false, detail: `mark ${decision.mark} did not resolve to an element` };

        try {
          if (decision.decision === "click_mark") {
            await handle.click({ timeout: timeoutMs });
            return { ok: true };
          }
          // type_mark — focus then fill (Playwright fill handles input/textarea/
          // contenteditable); fall back to type() if fill is unsupported.
          const text = decision.text ?? "";
          await handle.click({ timeout: timeoutMs }).catch(() => {});
          try {
            await handle.fill(text, { timeout: timeoutMs });
          } catch {
            await handle.type(text, { timeout: timeoutMs });
          }
          return { ok: true };
        } finally {
          await handle.dispose().catch(() => {});
        }
      } catch (err: any) {
        return { ok: false, detail: err?.message ?? String(err) };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Prompt building for the LLM brain (vision or text-only)
// ---------------------------------------------------------------------------

export function buildSomSystemPrompt(): string {
  return [
    "You repair a STUCK web-automation step by choosing ONE numbered mark.",
    "The page's visible, clickable elements are outlined with red numbered boxes.",
    "You are given each mark's id, role, text, aria-label, placeholder, and nearest label.",
    "Choose ONLY from the listed mark ids. NEVER invent selectors or DOM paths.",
    "",
    "Return ONLY strict JSON:",
    '{ "decision": "click_mark"|"type_mark"|"press_key"|"dismiss_overlay"|"cannot_decide",',
    '  "mark": number|null, "text": string|null, "key": string|null, "reason": string }',
    "Use cannot_decide if no mark plausibly resolves the blocker.",
  ].join("\n");
}

/** The active provider supports image input (vision). */
export function providerSupportsVision(): boolean {
  return getActiveCapabilities().vision === "native";
}

type CallLLMFn = (params: CallLLMParams) => Promise<{ content: Array<{ type: string; text?: string }> }>;

/**
 * Production SoM brain backed by callLLM. Includes the screenshot as an image
 * block ONLY when the active model supports vision; otherwise the numbered mark
 * metadata serves as a structured page map (text-only models like Bedrock/Kimi).
 */
export function createLlmSomBrain(opts: { model?: string; callLLMFn?: CallLLMFn } = {}): SomBrain {
  const call: CallLLMFn = opts.callLLMFn ?? (callLLM as unknown as CallLLMFn);
  return {
    async decide(input: SomBrainInput): Promise<SomDecision> {
      const system = buildSomSystemPrompt();
      const userText = buildSomUserMessage(input);

      const content: ContentBlock[] = [{ type: "text", text: userText }];
      if (input.visionSupported && input.screenshotBase64) {
        content.push({
          type: "image",
          source: { type: "base64", media_type: "image/jpeg", data: input.screenshotBase64 },
        });
      }
      const messages: Message[] = [{ role: "user", content }];

      const resp = await call({
        messages,
        system: [{ type: "text", text: system }],
        tools: [],
        model: opts.model,
        maxTokens: 1024,
      } as CallLLMParams);

      const text = resp.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim();
      return parseSomDecision(text);
    },
  };
}

export function buildSomUserMessage(input: SomBrainInput): string {
  const markLines = input.marks.map((m) =>
    `#${m.id} <${m.tag}${m.role ? ` role=${m.role}` : ""}> ${[m.text, m.ariaLabel, m.placeholder, m.nearestLabel].filter(Boolean).join(" | ").slice(0, 120)}`
  );
  return JSON.stringify(
    {
      task: input.task,
      failedAction: input.failedAction,
      blocker: { code: input.blocker.errorCode, message: input.blocker.message, field: input.blocker.field },
      snapshot: input.snapshotSummary,
      marks: markLines,
      screenshotIncluded: input.visionSupported && !!input.screenshotBase64,
    },
    null,
    2
  );
}
