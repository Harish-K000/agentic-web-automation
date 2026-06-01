/**
 * Recipe Executor
 *
 * Deterministically REPLAYS a Recipe's semantic actions against the live page.
 * Unlike the orchestrator (which scans every required field and plans from
 * scratch), the executor follows the recipe's learned action order, resolving
 * each action's target field and value at RUNTIME from a fresh active snapshot.
 *
 * Guarantees:
 *   - Never uses DOM refs or exact URLs from the recipe — only the recipe's
 *     fieldIntent. The concrete ref comes from the LIVE snapshot each run.
 *   - Dropdown option labels are matched by policy (widget resolver / adapters),
 *     never hardcoded — so option-label drift does not require a recipe rewrite.
 *   - Reuses the orchestrator's executeFieldAction so adapter/widget behavior is
 *     identical to a fresh run.
 *   - A required (non-optional) recipe action whose field is ABSENT is a
 *     structured failure — never silently skipped to a false "complete".
 *   - After all actions, a FINAL snapshot is verified: required fields must be
 *     zero (or the page advanced, or we stopped on a clean final-submit gate).
 *   - Applies the same safety policy: sensitive fields and unauthorized final
 *     submit return structured blockers.
 *   - Identifies only the single failed field/widget on failure, with before/
 *     after snapshot summaries for repair evidence.
 */

import type {
  ActiveLayer,
  BlockerInfo,
  ButtonNode,
  EmailVerifier,
  ExecuteToolFn,
  FieldNode,
  Recipe,
  RecipeAction,
  SemanticAction,
  WidgetResolver,
  WorkdayFieldIntent,
} from "../browser-agent/types.js";
import type { TaskOutcome } from "../browser-agent/runtime.js";
import {
  executeFieldAction,
  deriveSearch,
  isFilled,
  findCodeField,
  hostnameLabel,
  extractHint,
  type ExecOutcome,
} from "../browser-agent/orchestrator.js";
import { classifyFieldIntent } from "../browser-agent/adapters/workday.js";
import { resolveValue } from "../browser-agent/value-resolver.js";
import { verifyValueCommitted } from "../browser-agent/verification/verify.js";
import { normalizeFieldIntent } from "./discovery-prompts.js";
import { dismissOverlay } from "../browser-agent/perception/overlay-detector.js";
import * as workday from "../browser-agent/adapters/workday.js";
import * as generic from "../browser-agent/adapters/generic.js";
import {
  classifyPrimaryAction,
  finalSubmitBlocker,
  checkSensitiveField,
} from "./safety-policy.js";
import type { RecipeRunResult, RecipeFailure, ReplayMetrics } from "./recipe-types.js";

export interface RecipeExecutorContext {
  executeTool: ExecuteToolFn;
  /** Build a fresh active snapshot (Playwright-native or JS extraction). */
  snapshot: () => Promise<ActiveLayer>;
  profile: Record<string, any>;
  widgetResolver?: WidgetResolver;
  allowFinalSubmit: boolean;
  /** Emailed-code verifier (Gmail IMAP). When present, WaitForEmailVerification
   *  is handled autonomously; when absent it blocks EMAIL_CREDENTIALS_REQUIRED. */
  emailVerifier?: EmailVerifier;
  /** Original task text (for company/job-title hints). */
  task?: string;
  /** Freeform context (for company/job-title hints). */
  context?: string;
  /** Session start time for email selection windowing. Defaults to now. */
  sessionStart?: Date;
  signal?: AbortSignal;
  onEvent?: (event: Record<string, any>) => void;
  onPayload?: (event: Record<string, any>) => void;
  /** Field-action executor seam (defaults to the orchestrator's). Injectable for tests. */
  execField?: (
    action: SemanticAction,
    field: FieldNode,
    executeTool: ExecuteToolFn,
    platform: string,
    widgetResolver?: WidgetResolver
  ) => Promise<ExecOutcome>;
  /** Primary-action click seam (defaults to the real adapter click). The
   *  final-submit SAFETY GATE runs before this and cannot be bypassed.
   *  `advanced` MUST only be true when the page/step verifiably changed. */
  clickPrimary?: (layer: ActiveLayer, platform: string) => Promise<PrimaryActionOutcome>;
  /** Upload seam (defaults to the real adapter upload). Injectable for tests. */
  uploadFile?: (filePath: string, field: FieldNode | undefined, platform: string) => Promise<ExecOutcome>;
  /** Nested-menu select seam (defaults to the deterministic resolver). Injectable for tests. */
  selectPath?: (optionPath: string[], field: FieldNode, platform: string) => Promise<ExecOutcome>;
  /**
   * Optional Set-of-Mark vision repair. Invoked ONLY when a deterministic
   * action fails, at most once per failed action. Returns whether the page
   * state changed (so replay can continue). The closure itself enforces the
   * trigger policy + per-page cap and performs all logging/cleanup.
   */
  somRepair?: (input: { failure: RecipeFailure; actionKey: string }) => Promise<{ ok: boolean; changed: boolean }>;
}

/** Outcome of a primary action. `advanced` proves the page/step actually changed. */
export interface PrimaryActionOutcome extends ExecOutcome {
  advanced?: boolean;
  /** Human-readable reason the page was (or was not) considered advanced. */
  advanceEvidence?: string;
}

const SETTLE_MS = 250;

/**
 * Execute a recipe's actions in order. Returns a RecipeRunResult; on failure
 * the RecipeFailure names only the field/widget that failed.
 */
export async function executeRecipe(
  recipe: Recipe,
  ctx: RecipeExecutorContext
): Promise<RecipeRunResult> {
  const platform = recipe.platform;
  const execField = ctx.execField ?? executeFieldAction;
  const clickPrimary =
    ctx.clickPrimary ?? ((layer: ActiveLayer, platform: string) => defaultClickPrimary(layer, platform, ctx));
  const uploadFile = ctx.uploadFile ?? ((p, f, plat) => defaultUploadFile(p, f, plat, ctx));
  const selectPath = ctx.selectPath ?? ((path, f, plat) => selectOptionPath(path, f, plat, ctx));

  // SoM vision repair is attempted at most once per failed action (the closure
  // enforces trigger policy + per-page cap). Returns true if state changed.
  const trySom = async (failureObj: RecipeFailure, actionKey: string): Promise<boolean> => {
    if (!ctx.somRepair) return false;
    try {
      const r = await ctx.somRepair({ failure: failureObj, actionKey });
      return r.ok && r.changed;
    } catch {
      return false; // SoM repair must never crash deterministic replay
    }
  };

  let layer = await ctx.snapshot();
  let step = 0;
  let filled = 0;
  const skippedRequiredActions: string[] = [];
  let advancedAfterPrimaryAction = false;
  // When true, skip FillField/SelectOption steps until the next nav click because
  // the last nav click landed on a non-auth page (user is already signed in and
  // the auth-flow pages were bypassed).
  let skipUntilNextNav = false;

  for (const action of recipe.actions) {
    step++;
    if (ctx.signal?.aborted) {
      return blocked(step, { errorCode: "USER_INPUT_REQUIRED", message: "Cancelled." }, metrics());
    }

    ctx.onEvent?.({ type: "recipe_action", step, action: action.type, fieldIntent: action.fieldIntent });

    // ── Overlay / start-application action ────────────────────────────────
    if (action.type === "DismissOverlay" || action.type === "StartApplication") {
      if (layer.hasOverlay || layer.buttons.some((b) => /apply manually|autofill with resume/i.test(b.label))) {
        const applyManually = layer.buttons.find((b) => /apply manually/i.test(b.label));
        const ok = applyManually
          ? (await workday.startApplication(ctx.executeTool, layer.url)).ok
          : await dismissOverlay(ctx.executeTool);
        ctx.onPayload?.({ type: "recipe_overlay", step, ok });
        await sleep(500);
        layer = await ctx.snapshot();
      }
      continue;
    }

    // ── Primary action (advance vs final submit) ──────────────────────────
    if (action.type === "ClickPrimaryAction" || action.type === "SubmitStep") {
      // Navigation click: recipe specifies a searchText that doesn't match the
      // standard wizard button (Save and Continue / Next / Submit). Used for
      // pre-form navigation like "Apply", "Sign In", "Apply Manually", etc.
      const isNavClick =
        action.searchText &&
        !/save.and.continue|next|submit/i.test(action.searchText) &&
        (!layer.submitButton ||
          !action.searchText.split("|").some((alt) =>
            layer.submitButton!.label.toLowerCase().includes(alt.trim().toLowerCase())
          ));
      if (isNavClick) {
        // Entering a new nav step — reset the skip-until-next-nav flag first
        // so the following fields (on the new page) are evaluated fresh.
        skipUntilNextNav = false;
        const before = summarizeLayer(layer);
        const nav = await clickNavButton(action.searchText!, layer, ctx);
        ctx.onPayload?.({ type: "recipe_nav_action", step, ok: nav.ok, advanced: nav.advanced, searchText: action.searchText });
        if (!nav.ok) {
          const failObj: RecipeFailure = {
            fieldLabel: action.searchText,
            blocker: nav.blocker ?? { errorCode: "USER_INPUT_REQUIRED", message: `Navigation button "${action.searchText}" not found.` },
            step, beforeSnapshot: before, afterSnapshot: before,
          };
          return failure(step, failObj, metrics());
        }
        if (nav.advanced === true) {
          advancedAfterPrimaryAction = true;
          await sleep(SETTLE_MS);
          layer = await ctx.snapshot();
          // Detect whether the new page is an auth/sign-in page (has a password
          // field). If it's NOT an auth page, the recipe's subsequent auth steps
          // (fill email, fill password, click Sign In) should be skipped.
          const hasPasswordField = layer.fields.some(
            (f) => /password/i.test(f.label ?? "") || f.type === "password"
          );
          if (!hasPasswordField && /^apply$/i.test(action.searchText ?? "")) {
            skipUntilNextNav = true;
          }
        } else {
          await sleep(SETTLE_MS);
          layer = await ctx.snapshot();
        }
        continue;
      }

      const kind = classifyPrimaryAction(layer.submitButton?.label);
      if ((kind === "final_submit" || action.type === "SubmitStep") && !ctx.allowFinalSubmit) {
        const summary = `${filled} field(s) filled on "${layer.stepTitle ?? layer.title}"`;
        ctx.onEvent?.({ type: "recipe_final_submit_blocked", step, label: layer.submitButton?.label });
        // Record outstanding required fields so the verifier cannot let a final
        // submit hide missing required fields.
        return cleanFinalSubmit(step, finalSubmitBlocker(summary), metrics(layer));
      }
      const before = summarizeLayer(layer);
      const advance = await clickPrimary(layer, platform);
      ctx.onPayload?.({ type: "recipe_primary_action", step, ok: advance.ok, advanced: advance.advanced === true, advanceEvidence: advance.advanceEvidence, label: layer.submitButton?.label });
      if (!advance.ok) {
        const after = summarizeLayer(await ctx.snapshot());
        const failObj: RecipeFailure = {
          fieldLabel: layer.submitButton?.label,
          blocker: advance.blocker ?? { errorCode: "VALUE_NOT_COMMITTED", message: "Primary action clicked but the page did not advance." },
          step, beforeSnapshot: before, afterSnapshot: after,
        };
        if (await trySom(failObj, `primary:${layer.submitButton?.label ?? ""}:${failObj.blocker.errorCode}`)) {
          advancedAfterPrimaryAction = true;
          await sleep(SETTLE_MS);
          layer = await ctx.snapshot();
          continue;
        }
        return failure(step, failObj, metrics());
      }
      // Only treat the page as advanced when the click reported VERIFIED advance.
      if (advance.advanced === true) advancedAfterPrimaryAction = true;
      await sleep(SETTLE_MS);
      layer = await ctx.snapshot();

      // Auto-handle "How would you like to apply?" overlay that appears after
      // clicking the Apply button on Workday job listing pages. Click "Apply
      // Manually" automatically so the recipe can proceed to fill the form.
      const applyManuallyBtn = layer.buttons.find((b) => /apply manually/i.test(b.label));
      if (applyManuallyBtn) {
        await ctx.executeTool("computer", { action: "left_click", ref: applyManuallyBtn.ref });
        ctx.onPayload?.({ type: "recipe_auto_apply_manually", step });
        skipUntilNextNav = false; // entering a new page — re-enable field processing
        await sleep(2000);
        layer = await ctx.snapshot();
        // If no password field on the new page, auth fields can be skipped
        const hasPassword = layer.fields.some((f) => /password/i.test(f.label ?? "") || f.type === "password");
        if (!hasPassword) skipUntilNextNav = true;
      }
      continue;
    }

    // ── Email verification (autonomous when a verifier is configured) ──────
    if (action.type === "WaitForEmailVerification") {
      if (!ctx.emailVerifier) {
        return failure(step, {
          fieldLabel: action.fieldIntent,
          blocker: {
            errorCode: "EMAIL_CREDENTIALS_REQUIRED",
            message: "Recipe needs emailed-code verification, but no email verifier is configured (set GMAIL_IMAP_USER / GMAIL_IMAP_APP_PASSWORD).",
          },
          step,
        }, metrics());
      }

      const ev = await handleEmailVerification(action, layer, platform, ctx);
      ctx.onPayload?.({ type: "recipe_email_verification", step, ok: ev.ok, advanced: ev.advanced === true, blocker: ev.blocker?.errorCode });
      if (!ev.ok) {
        return failure(step, {
          fieldLabel: action.fieldIntent,
          blocker: ev.blocker ?? { errorCode: "EMAIL_NOT_FOUND", message: "Email verification did not complete." },
          step,
        }, metrics());
      }
      if (ev.advanced === true) advancedAfterPrimaryAction = true;
      else filled++; // a committed code counts as progress on this page
      await sleep(SETTLE_MS);
      layer = await ctx.snapshot();
      continue;
    }

    // ── UploadFile ────────────────────────────────────────────────────────
    if (action.type === "UploadFile") {
      // Normalize legacy/generated intents (files.resume → resume, etc.) so the
      // value resolves against the profile. Personal file paths from the model
      // are NOT trusted when an intent is present — the path comes from profile.
      const intent = (normalizeFieldIntent(action.fieldIntent) as WorkdayFieldIntent) ?? ("resume" as WorkdayFieldIntent);
      // Profile-bound uploads ALWAYS resolve from the local profile. A recipe
      // (generated or old/saved) that carries a literal filePath alongside a
      // fieldIntent must NOT bypass profile.files.* — ignore the stale path.
      const filePath = action.fieldIntent
        ? resolveValue(intent, ctx.profile)
        : action.filePath ?? resolveValue(intent, ctx.profile);
      if (!filePath || String(filePath).trim() === "") {
        if (action.optional) {
          skippedOptional(ctx, step, action, "no_file_path");
          continue;
        }
        return failure(step, {
          fieldLabel: intent,
          fieldIntent: intent,
          blocker: { errorCode: "USER_INPUT_REQUIRED", message: missingFileMessage(intent) },
          step,
        }, metrics());
      }
      // Resolve the file input field using the NORMALIZED intent.
      const fileField = action.fieldIntent ? findFieldForAction(layer, { ...action, fieldIntent: intent }) : undefined;
      const before = summarizeLayer(layer);
      const up = await uploadFile(String(filePath), fileField, platform);
      ctx.onPayload?.({ type: "recipe_upload", step, intent: action.fieldIntent, ok: up.ok });
      if (!up.ok) {
        const after = summarizeLayer(await ctx.snapshot());
        const failObj: RecipeFailure = {
          fieldLabel: intent,
          fieldIntent: intent,
          blocker: up.blocker ?? { errorCode: "VALUE_NOT_COMMITTED", message: "File upload did not commit." },
          step, beforeSnapshot: before, afterSnapshot: after,
        };
        // SoM vision repair — the upload widget may be hidden/covered/custom.
        if (await trySom(failObj, `upload:${intent}:${failObj.blocker.errorCode}`)) {
          filled++;
          await sleep(SETTLE_MS);
          layer = await ctx.snapshot();
          continue;
        }
        return failure(step, failObj, metrics());
      }
      filled++;
      await sleep(SETTLE_MS);
      layer = await ctx.snapshot();
      continue;
    }

    // ── Field action: resolve target field at runtime by intent ───────────
    // If we just clicked "Apply" and landed on a non-auth page (no password
    // field), skip all fields until the next nav click — these are auth-flow
    // steps the user bypassed because they are already signed in.
    if (skipUntilNextNav) {
      skippedOptional(ctx, step, action, "auth_flow_bypassed_already_signed_in");
      continue;
    }

    const field = findFieldForAction(layer, action);
    if (!field) {
      if (action.optional) {
        skippedOptional(ctx, step, action, "field_not_present");
        continue;
      }
      // Auth/credential fields (loginEmail, loginPassword, credentials.*) are
      // auto-skipped when absent — the user may already be signed in, so the
      // sign-in page was never shown. Treating them as hard failures would block
      // otherwise-valid runs where authentication is pre-established.
      const isAuthField = /^(login|credentials?)\b/i.test(action.fieldIntent ?? "");
      if (isAuthField) {
        skippedOptional(ctx, step, action, "auth_field_not_present_already_signed_in");
        continue;
      }
      // A required recipe action whose field is absent is a STRUCTURED FAILURE.
      // Never skip-to-complete — but SoM may locate the field via vision first.
      const before = summarizeLayer(layer);
      ctx.onEvent?.({ type: "recipe_required_field_missing", step, fieldIntent: action.fieldIntent });
      const failObj: RecipeFailure = {
        fieldLabel: action.fieldIntent,
        fieldIntent: action.fieldIntent,
        blocker: {
          errorCode: "USER_INPUT_REQUIRED",
          message: `Required recipe field "${action.fieldIntent}" is not present on the page.`,
          field: action.fieldIntent,
        },
        step, beforeSnapshot: before,
      };
      if (await trySom(failObj, `missing-field:${action.fieldIntent}:USER_INPUT_REQUIRED`)) {
        await sleep(SETTLE_MS);
        layer = await ctx.snapshot();
        continue;
      }
      return failure(step, failObj, metrics());
    }

    // Safety: never auto-fill sensitive fields.
    const sensitive = checkSensitiveField(field.label);
    if (sensitive) {
      ctx.onEvent?.({ type: "recipe_sensitive_block", step, field: field.label });
      return failure(step, { fieldLabel: field.label, fieldIntent: action.fieldIntent, blocker: sensitive, step }, metrics());
    }

    if (isFilled(field)) {
      ctx.onEvent?.({ type: "recipe_field_skipped", step, field: field.label, reason: "already_filled" });
      continue;
    }

    // Resolve value at runtime: recipe literal (only for non-profile actions) or profile.
    const intent = classifyFieldIntent(field.label);
    const value = action.value ?? resolveValue(intent, ctx.profile);
    if (value == null || String(value).trim() === "") {
      // Field present but no value to fill. If required (non-optional) this is a
      // skipped required action — recorded and caught by the final check.
      if (!action.optional && field.required) skippedRequiredActions.push(field.label);
      ctx.onEvent?.({ type: "recipe_field_skipped", step, field: field.label, reason: "no_value" });
      continue;
    }

    // ── SelectOptionPath (nested menu) ────────────────────────────────────
    if (action.type === "SelectOptionPath" && action.optionPath && action.optionPath.length > 0) {
      const res = await selectPath(action.optionPath, field, platform);
      ctx.onPayload?.({ type: "recipe_option_path", step, field: field.label, segments: action.optionPath.length, ok: res.ok });
      if (!res.ok) {
        const before = summarizeLayer(layer);
        const after = summarizeLayer(await ctx.snapshot());
        return failure(step, {
          fieldLabel: field.label, fieldIntent: action.fieldIntent ?? intent,
          blocker: res.blocker ?? { errorCode: "VALUE_NOT_COMMITTED", message: `Option path did not commit on "${field.label}".`, field: field.label },
          step, beforeSnapshot: before, afterSnapshot: after,
        }, metrics());
      }
      filled++;
      await sleep(SETTLE_MS);
      layer = await ctx.snapshot();
      continue;
    }

    const semanticAction: SemanticAction = {
      type: action.type,
      fieldLabel: field.label,
      value: String(value),
      searchText: action.searchText ?? deriveSearch(String(value)),
      optionPath: action.optionPath,
    };

    const before = summarizeLayer(layer);
    const res = await execField(semanticAction, field, ctx.executeTool, platform, ctx.widgetResolver);
    ctx.onPayload?.({ type: "recipe_field_action", step, field: field.label, intent, ok: res.ok, blocker: res.blocker?.errorCode });

    if (!res.ok) {
      // Identify ONLY the failed field/widget — do not relearn the page.
      const after = summarizeLayer(await ctx.snapshot());
      const failObj: RecipeFailure = {
        fieldLabel: field.label,
        fieldIntent: action.fieldIntent ?? intent,
        blocker: res.blocker ?? { errorCode: "VALUE_NOT_COMMITTED", message: `Field "${field.label}" did not commit.`, field: field.label },
        step, beforeSnapshot: before, afterSnapshot: after,
      };
      // SoM vision repair (deterministic-first; this runs only after failure).
      if (await trySom(failObj, `field:${field.label}:${failObj.blocker.errorCode}`)) {
        filled++;
        await sleep(SETTLE_MS);
        layer = await ctx.snapshot();
        continue;
      }
      return failure(step, failObj, metrics());
    }

    filled++;
    await sleep(SETTLE_MS);
    // Re-snapshot lightly so subsequent intent lookups see committed state.
    layer = await ctx.snapshot();
  }

  // ── Final verification ─────────────────────────────────────────────────────
  const finalLayer = await ctx.snapshot();
  const missingLabels = finalLayer.fields.filter((f) => f.required && !isFilled(f)).map((f) => f.label);
  const m = metrics(finalLayer, missingLabels);

  // The page advanced after a primary action → this page is done.
  if (advancedAfterPrimaryAction) {
    return { ok: true, outcome: complete(recipe, step, filled), metrics: m };
  }

  // No required fields missing and no skipped required actions → complete.
  if (missingLabels.length === 0 && skippedRequiredActions.length === 0) {
    return { ok: true, outcome: complete(recipe, step, filled), metrics: m };
  }

  // Required fields remain → NOT complete. Precise, single structured blocker.
  const allMissing = Array.from(new Set([...missingLabels, ...skippedRequiredActions]));
  return failure(step, {
    fieldLabel: allMissing[0],
    blocker: {
      errorCode: "USER_INPUT_REQUIRED",
      message: `Required field(s) not completed after recipe replay: ${allMissing.join(", ")}.`,
      field: allMissing[0],
    },
    step,
  }, m);

  // metrics() closure — built from the loop-local trackers.
  function metrics(snapshotLayer?: ActiveLayer, finalMissing?: string[]): ReplayMetrics {
    const requiredMissingAfterReplay =
      finalMissing ??
      (snapshotLayer
        ? snapshotLayer.fields.filter((f) => f.required && !isFilled(f)).map((f) => f.label)
        : []);
    return {
      skippedRequiredActions: [...skippedRequiredActions],
      requiredMissingAfterReplay,
      advancedAfterPrimaryAction,
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Precise "missing file path" message naming the expected profile keys. */
function missingFileMessage(intent: string): string {
  if (intent === "resume") {
    return "No file path in profile for resume — expected profile.files.resume or profile.resume.";
  }
  if (intent === "coverLetter") {
    return "No file path in profile for coverLetter — expected profile.files.coverLetter or profile.coverLetter.";
  }
  return `No file path in profile for "${intent}".`;
}

function skippedOptional(ctx: RecipeExecutorContext, step: number, action: RecipeAction, reason: string): void {
  ctx.onEvent?.({ type: "recipe_field_skipped", step, fieldIntent: action.fieldIntent, reason, optional: true });
}

/**
 * Click an arbitrary navigation button by text label (e.g. "Apply", "Sign In").
 * Used for pre-form navigation steps where no standard wizard submitButton exists.
 * Tries layer.buttons first, then falls back to a JS click by visible text.
 */
async function clickNavButton(
  searchText: string,
  layer: ActiveLayer,
  ctx: RecipeExecutorContext
): Promise<PrimaryActionOutcome> {
  const alts = searchText.split("|").map((s) => s.trim().toLowerCase());

  // 1. Find in the current layer's button list
  const btn = layer.buttons.find((b) =>
    alts.some((alt) => b.label.toLowerCase().includes(alt))
  );

  if (btn) {
    const r = await ctx.executeTool("computer", { action: "left_click", ref: btn.ref });
    if (!r.success) {
      return { ok: false, advanced: false, blocker: { errorCode: "USER_INPUT_REQUIRED", message: `Click failed for "${searchText}".` } };
    }
    await sleep(1800);
    const after = await ctx.snapshot();
    const advanced = after.url !== layer.url || after.fingerprint !== layer.fingerprint;
    return { ok: true, advanced, advanceEvidence: advanced ? `page changed after clicking "${btn.label}"` : undefined };
  }

  // 2. CDP coordinate click — scroll element into view, get viewport coords,
  // then dispatch a real mouse event (triggers React/Angular event listeners).
  const coordResult = await ctx.executeTool("javascript_tool", {
    code: `(function() {
      const alts = ${JSON.stringify(alts)};
      const sel = 'button, a, [role="button"], [type="submit"], input[type="submit"]';
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const txt = (el.textContent || el.value || el.getAttribute('aria-label') || '').trim().toLowerCase();
        if (alts.some(a => txt.includes(a))) {
          el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: el.textContent.trim().slice(0, 80) });
        }
      }
      return 'not_found';
    })()`,
  });

  const coordStr = String(coordResult.output ?? "");

  if (coordResult.success && !coordStr.startsWith("not_found")) {
    let coords: { x: number; y: number; label: string };
    try {
      coords = JSON.parse(coordStr);
      await ctx.executeTool("computer", { action: "left_click", coordinate: [coords.x, coords.y] });
      await sleep(2200);
      const after = await ctx.snapshot();
      const advanced = after.url !== layer.url || after.fingerprint !== layer.fingerprint;
      if (advanced) return { ok: true, advanced: true, advanceEvidence: `page changed after clicking "${coords.label}"` };
    } catch { /* fall through to navigate fallback */ }
  }

  // 3. Navigate fallback — for "Apply" on Workday, try appending /apply to the
  // current URL. This bypasses React click-handler issues entirely.
  if (alts.some((a) => /^apply$/.test(a))) {
    const applyUrl = layer.url.replace(/[?#].*$/, "") + "/apply";
    await ctx.executeTool("navigate", { url: applyUrl });
    await sleep(3000);
    const after = await ctx.snapshot();
    const advanced = after.url !== layer.url || after.fingerprint !== layer.fingerprint;
    return { ok: true, advanced, advanceEvidence: advanced ? `navigated to ${applyUrl}` : "navigated but page unchanged" };
  }

  return { ok: false, advanced: false, blocker: { errorCode: "USER_INPUT_REQUIRED", message: `Navigation button "${searchText}" not found on page.` } };
}

/**
 * Real primary-action click (Save and Continue / Next) + SNAPSHOT-BASED advance
 * detection. URL-only checks miss Workday multi-step flows that advance without
 * a URL change, so we compare structural snapshot signals (fingerprint, step
 * title, required-field set, primary-button label, overlay/final-submit state).
 * A click that does not advance is a structured failure (not a false complete).
 */
async function defaultClickPrimary(
  layer: ActiveLayer,
  platform: string,
  ctx: RecipeExecutorContext
): Promise<PrimaryActionOutcome> {
  const click =
    platform === "workday"
      ? await workday.clickSaveAndContinue(ctx.executeTool, layer.submitButton?.ref)
      : await generic.clickButton(ctx.executeTool, layer.submitButton?.ref ?? "");
  if (!click.ok) {
    return { ok: false, advanced: false, blocker: click.blocker ?? { errorCode: "VALUE_NOT_COMMITTED", message: "Primary action click failed." } };
  }
  const r = await pollForAdvance(layer, ctx);
  if (!r.advanced) {
    return {
      ok: false,
      advanced: false,
      advanceEvidence: r.evidence,
      blocker: {
        errorCode: "VALUE_NOT_COMMITTED",
        message: `Primary action ("${layer.submitButton?.label ?? "Save and Continue"}") clicked but the page did not advance: ${r.evidence}`,
      },
    };
  }
  return { ok: true, advanced: true, advanceEvidence: r.evidence };
}

/**
 * Snapshot-based advance detection. Compares two layers for a MEANINGFUL change
 * (not just data-hanzi-id ref churn). Returns advanced + human-readable evidence.
 */
export function detectAdvance(
  before: ActiveLayer,
  after: ActiveLayer
): { advanced: boolean; evidence: string } {
  if (after.url !== before.url) {
    return { advanced: true, evidence: `URL changed (${before.url} → ${after.url})` };
  }
  if (after.fingerprint !== before.fingerprint) {
    return { advanced: true, evidence: "page fingerprint changed" };
  }
  if ((after.stepTitle ?? "") !== (before.stepTitle ?? "")) {
    return { advanced: true, evidence: `step title changed ("${before.stepTitle ?? ""}" → "${after.stepTitle ?? ""}")` };
  }
  const beforeSet = requiredFieldSet(before);
  const afterSet = requiredFieldSet(after);
  if (beforeSet !== afterSet) {
    return { advanced: true, evidence: "required-field set changed" };
  }
  const beforeSubmit = before.submitButton?.label ?? "";
  const afterSubmit = after.submitButton?.label ?? "";
  if (beforeSubmit !== afterSubmit) {
    return { advanced: true, evidence: `primary button changed ("${beforeSubmit}" → "${afterSubmit}")` };
  }
  // A final-submit confirmation appearing is an advance.
  if (
    classifyPrimaryAction(afterSubmit) === "final_submit" &&
    classifyPrimaryAction(beforeSubmit) !== "final_submit"
  ) {
    return { advanced: true, evidence: "final-submit confirmation appeared" };
  }
  if (after.hasOverlay !== before.hasOverlay || (after.overlayTitle ?? "") !== (before.overlayTitle ?? "")) {
    return { advanced: true, evidence: "overlay state changed" };
  }
  return { advanced: false, evidence: "no meaningful change (url/fingerprint/step/fields/buttons unchanged)" };
}

/** Sorted "label:type" set of required fields — stable across ref churn. */
function requiredFieldSet(layer: ActiveLayer): string {
  return layer.fields
    .filter((f) => f.required)
    .map((f) => `${f.label}:${f.type}`)
    .sort()
    .join("|");
}

/**
 * Poll fresh snapshots until the page advances (or timeout). `extraAdvance`
 * lets callers add a domain-specific success signal (e.g. email-verification
 * state cleared).
 */
async function pollForAdvance(
  before: ActiveLayer,
  ctx: RecipeExecutorContext,
  opts?: { timeoutMs?: number; extraAdvance?: (after: ActiveLayer) => boolean }
): Promise<{ advanced: boolean; evidence: string; after: ActiveLayer }> {
  const timeoutMs = opts?.timeoutMs ?? 3000;
  const start = Date.now();
  let after = before;
  let evidence = "no snapshot captured";
  while (Date.now() - start < timeoutMs) {
    await sleep(300);
    after = await ctx.snapshot();
    const d = detectAdvance(before, after);
    if (d.advanced) return { advanced: true, evidence: d.evidence, after };
    if (opts?.extraAdvance?.(after)) return { advanced: true, evidence: "verification state cleared", after };
    evidence = d.evidence;
  }
  return { advanced: false, evidence, after };
}

/** Click an arbitrary button by ref (computer left_click). Returns true if no error. */
async function clickButtonRef(ctx: RecipeExecutorContext, ref: string): Promise<boolean> {
  const r = await ctx.executeTool("computer", { action: "left_click", ref });
  return !r.error;
}

/**
 * Find the button that commits an email-verification step. Prefers explicit
 * verification verbs, falling back to generic advance buttons / submitButton.
 */
export function findVerificationContinueButton(layer: ActiveLayer): ButtonNode | undefined {
  const prefs = [/verify/i, /continue/i, /submit\s*code/i, /confirm/i, /^next$/i, /save and continue/i];
  for (const re of prefs) {
    const b = layer.buttons.find((btn) => re.test(btn.label));
    if (b) return b;
  }
  return layer.submitButton;
}

/** Real upload (Workday finds its own input; generic needs the field ref). */
async function defaultUploadFile(
  filePath: string,
  field: FieldNode | undefined,
  platform: string,
  ctx: RecipeExecutorContext
): Promise<ExecOutcome> {
  if (platform === "workday") {
    return workday.uploadFile(ctx.executeTool, filePath);
  }
  if (!field) return { ok: false, blocker: { errorCode: "USER_INPUT_REQUIRED", message: "No file input field found." } };
  return generic.uploadFile(ctx.executeTool, field.ref, filePath);
}

/**
 * Autonomous email verification during recipe replay. Builds safe hints,
 * calls the verifier, and either navigates a magic link or fills an OTP code.
 * Returns advanced=true only when the page/verification state verifiably moved.
 */
async function handleEmailVerification(
  action: RecipeAction,
  layer: ActiveLayer,
  platform: string,
  ctx: RecipeExecutorContext
): Promise<PrimaryActionOutcome> {
  const verifier = ctx.emailVerifier!;
  const hintSource = `${ctx.task ?? ""}\n${ctx.context ?? ""}`;
  const verification = await verifier({
    sessionStart: ctx.sessionStart ?? new Date(),
    company: extractHint(hintSource, "company") || hostnameLabel(layer.url),
    jobTitle: extractHint(hintSource, "job") || extractHint(hintSource, "title"),
    platform: layer.platform,
    applicationUrl: layer.url,
  });

  if (verification.status === "blocked" || (!verification.code && !verification.link)) {
    return { ok: false, blocker: verification.blocker ?? { errorCode: "EMAIL_NOT_FOUND", message: "No verification email found." } };
  }

  // Magic link → navigate; advanced only when URL/verification state changed.
  if (verification.kind === "link" && verification.link) {
    const beforeUrl = layer.url;
    await ctx.executeTool("navigate", { url: verification.link, confirm_cross_domain: true });
    await sleep(1200);
    const after = await ctx.snapshot();
    const advanced = after.url !== beforeUrl || !needsEmailVerificationLocal(after);
    if (!advanced) {
      return { ok: false, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: "Verification link did not change the page state." } };
    }
    return { ok: true, advanced: true };
  }

  // OTP code → fill the code input, commit, then drive the verification step to
  // completion (click Verify/Continue if the page still demands it).
  if (verification.code) {
    const codeField = findCodeField(layer);
    if (!codeField) {
      return { ok: false, blocker: { errorCode: "USER_INPUT_REQUIRED", message: "Got a verification code from email but found no code input on the page." } };
    }
    const fill = await (platform === "workday"
      ? workday.fillTextField(ctx.executeTool, codeField.ref, verification.code)
      : generic.fillTextField(ctx.executeTool, codeField.ref, verification.code));
    if (!fill.ok) {
      return { ok: false, blocker: fill.blocker ?? { errorCode: "VALUE_NOT_COMMITTED", message: "Could not fill the verification code." } };
    }
    ctx.onPayload?.({ type: "recipe_email_code_filled", field: codeField.label });
    await sleep(400);
    const committed = await verifyValueCommitted(ctx.executeTool, verification.code);

    // Fresh snapshot: is the verification step still demanding action?
    const afterFill = await ctx.snapshot();
    if (!needsEmailVerificationLocal(afterFill)) {
      // Entering the code alone cleared the verification state → done.
      ctx.onPayload?.({ type: "recipe_email_verification_complete", via: "auto_after_fill" });
      return { ok: true, advanced: true, advanceEvidence: "verification state cleared after code entry" };
    }

    // Still needs verification → find and click the continue/verify button.
    const btn = findVerificationContinueButton(afterFill);
    if (!btn) {
      ctx.onPayload?.({ type: "recipe_email_verification_failure", reason: "no_continue_button" });
      return {
        ok: false,
        blocker: committed.ok
          ? { errorCode: "USER_INPUT_REQUIRED", message: "Verification code entered but the step requires a Verify/Continue button that was not found." }
          : { errorCode: "VALUE_NOT_COMMITTED", message: "Verification code did not commit and no continue button was found." },
      };
    }

    const clickOk = await clickButtonRef(ctx, btn.ref);
    ctx.onPayload?.({ type: "recipe_email_continue_clicked", label: btn.label, clickOk });
    if (!clickOk) {
      return { ok: false, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: `Could not click verification button "${btn.label}".` } };
    }

    // Accept success only when the page/step changed OR verification state is gone.
    const r = await pollForAdvance(afterFill, ctx, { extraAdvance: (a) => !needsEmailVerificationLocal(a) });
    if (!r.advanced) {
      ctx.onPayload?.({ type: "recipe_email_verification_failure", reason: "no_advance_after_button", evidence: r.evidence });
      return {
        ok: false,
        advanced: false,
        advanceEvidence: r.evidence,
        blocker: { errorCode: "VALUE_NOT_COMMITTED", message: `Clicked "${btn.label}" but verification did not complete: ${r.evidence}` },
      };
    }
    ctx.onPayload?.({ type: "recipe_email_verification_complete", via: "button", label: btn.label });
    return { ok: true, advanced: true, advanceEvidence: r.evidence };
  }

  return { ok: false, blocker: { errorCode: "EMAIL_NOT_FOUND", message: "No verification code or link available." } };
}

/** Local copy of the email-verification cue check (reuses orchestrator export). */
function needsEmailVerificationLocal(layer: ActiveLayer): boolean {
  // Delegates to the orchestrator's detector via a lightweight inline check to
  // avoid a circular import surprise; mirrors needsEmailVerification cues.
  const hay = `${layer.title} ${layer.stepTitle ?? ""} ${layer.fields.map((f) => f.label).join(" ")}`.toLowerCase();
  return /(enter|input).{0,20}code|verification code|one[-\s]?time|otp|we (?:sent|emailed)|check your (?:email|inbox)|confirm your email/.test(hay);
}

/** Deterministic nested-menu resolver: select each segment in order. */
async function selectOptionPath(
  optionPath: string[],
  field: FieldNode,
  platform: string,
  ctx: RecipeExecutorContext
): Promise<ExecOutcome> {
  for (const segment of optionPath) {
    const res =
      platform === "workday"
        ? await workday.selectWorkdayOption(ctx.executeTool, field.ref, segment)
        : await generic.selectOption(ctx.executeTool, field, segment);
    if (!res.ok) return res;
    await sleep(200);
  }
  return { ok: true };
}

/** Find the live field that matches a recipe action's intent. */
function findFieldForAction(layer: ActiveLayer, action: RecipeAction): FieldNode | undefined {
  if (!action.fieldIntent) return undefined;
  const want = action.fieldIntent.toLowerCase();
  // Also try the bare leaf (e.g. "personal.email" → "email", "personal.firstName" → "firstname")
  // because classifyFieldIntent returns the leaf name, not the namespaced version.
  const leaf = want.split(".").pop() ?? want;
  return layer.fields.find((f) => {
    const classified = classifyFieldIntent(f.label).toLowerCase();
    return classified === want || classified === leaf;
  });
}

/** Redacted snapshot summary for repair evidence — labels/types only, no values. */
function summarizeLayer(layer: ActiveLayer): Record<string, any> {
  return {
    url: layer.url,
    stepTitle: layer.stepTitle,
    requiredMissing: layer.requiredMissing,
    fields: layer.fields.map((f) => ({ label: f.label, type: f.type, required: f.required, filled: isFilled(f) })),
    buttons: layer.buttons.map((b) => b.label),
  };
}

function complete(recipe: Recipe, step: number, filled: number): TaskOutcome {
  return { status: "complete", answer: `Recipe ${recipe.id} replayed (${filled} field(s)).`, steps: step };
}

function failure(step: number, f: RecipeFailure, metrics: ReplayMetrics): RecipeRunResult {
  return {
    ok: false,
    outcome: { status: "blocked", answer: `[${f.blocker.errorCode}] ${f.blocker.message}`, steps: step, blocker: f.blocker },
    failure: f,
    metrics,
  };
}

/** A clean final-submit gate counts as a successful fill awaiting approval. */
function cleanFinalSubmit(step: number, blocker: BlockerInfo, metrics: ReplayMetrics): RecipeRunResult {
  return {
    ok: true,
    outcome: { status: "blocked", answer: `[${blocker.errorCode}] ${blocker.message}`, steps: step, blocker },
    metrics,
  };
}

function blocked(step: number, blocker: BlockerInfo, metrics: ReplayMetrics): RecipeRunResult {
  return {
    ok: false,
    outcome: { status: "blocked", answer: blocker.message, steps: step, blocker },
    failure: { blocker, step },
    metrics,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export type { TaskOutcome };
