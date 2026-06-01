/**
 * Widget Resolver — Click + Catch + Learn
 *
 * Orchestrates the full flow for complex typeahead / search-prompt dropdowns
 * (e.g. Workday school/company/degree prompt fields) using Playwright-native
 * network interception rather than LLM DOM scraping:
 *
 *   1. Click/open the widget (Playwright locator actionability).
 *   2. Start network capture before the action that triggers the search request.
 *   3. Type search text.
 *   4. Press Enter if required (consulting negative memory first).
 *   5. Catch relevant JSON responses.
 *   6. Parse response bodies into normalized option candidates.
 *   7. Apply per-intent matching policy (not a single global threshold).
 *   8. If confident: click the matching VISIBLE UI option to commit state.
 *   9. Verify the field value committed.
 *  10. Save the learned endpoint/schema pattern.
 *  11. Write a selection log entry (what was available, chosen, score, policy).
 *  12. If ambiguous or policy-blocked: return structured error with candidates.
 *  13. If no network candidates: return NO_NETWORK_CANDIDATES for fallback.
 *
 * Per-intent matching policies (matching-policy.ts):
 *   - phoneCountryCode: exact_or_alias + required numeric-code token
 *   - EEO / authorization: configured_only — no fuzzy guessing
 *   - degree: fuzzy_medium (0.70 threshold)
 *   - school / company / fieldOfStudy: fuzzy_high (0.82)
 *   - default: fuzzy_high
 *
 * Negative memory (negative-memory.ts):
 *   - If search_with_enter previously failed, skip Enter this run.
 *   - Prevents retrying known-failing strategies per widget.
 *
 * Selection log (selection-log.ts):
 *   - Written after every resolution attempt (success or failure).
 *   - Contains only label + score for candidates — no raw API values.
 *
 * Security:
 *   - Raw API response bodies are parsed in-process and discarded.
 *   - Only normalized (label, opaque-id) tuples are propagated.
 *   - Headers, cookies, and tokens are never captured or logged.
 *   - Sensitive-looking fields are redacted before any processing.
 */

import type { Page, Locator } from "playwright-core";
import type { WorkdayFieldIntent, Platform } from "../browser-agent/types.js";
import { NetworkCapture, type CapturedResponse } from "./network-capture.js";
import { WidgetSchemaStore } from "./widget-schema-store.js";
import { rankCandidates } from "../browser-agent/util/fuzzy.js";
import {
  getPolicyForIntent,
  deriveRequiredToken,
  applyPolicy,
  type MatchingPolicy,
} from "./matching-policy.js";
import { NegativeMemory, type WidgetStrategy } from "./negative-memory.js";
import { SelectionLog, type SelectionLogEntry } from "./selection-log.js";
import { classifyWidget } from "./widget-classifier.js";
import { collectWidgetEvidence } from "./widget-evidence.js";
import { getConfigForPlatform } from "./platform-configs/index.js";
import { resolveScopedSearchInput } from "./workday-field-scope.js";
import { isStableSelector } from "./selector-stability.js";
import { resolveHierarchicalSelect } from "./resolvers/hierarchical-select.js";
import { resolveFlatSelect } from "./resolvers/flat-select.js";
import { resolveStub } from "./resolvers/stub-resolver.js";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface WidgetResolverInput {
  page: Page;
  /** Playwright locator for the field/trigger to open. */
  fieldLocator: Locator;
  /** Target label we want to select. */
  targetValue: string;
  /** Text to type in the search box. Defaults to targetValue. */
  searchText?: string;
  platform: Platform;
  /** Used for schema storage and policy lookup — normalized before use. */
  fieldLabel: string;
  /**
   * WorkdayFieldIntent if known — used to look up the correct matching policy.
   * Defaults to "other" (fuzzy_high, 0.82 threshold) when absent.
   */
  intent?: WorkdayFieldIntent | "other";
  /**
   * Whether Enter must be pressed to trigger the remote search.
   * Undefined = check learned schema first, then default to true for Workday.
   */
  requiresEnter?: boolean;
  schemaStore: WidgetSchemaStore;
  /** Optional — consulted before choosing strategy; updated on failure. */
  negativeMemory?: NegativeMemory;
  /** Optional — a selection log entry is written after every attempt. */
  selectionLog?: SelectionLog;
  /** Per-action timeout (ms). Defaults to 3 000. */
  actionTimeoutMs?: number;
  /** How long to wait for network responses after triggering the search (ms). */
  networkWaitMs?: number;
  /** Additional wait after the first response arrives, for settling (ms). */
  networkSettleMs?: number;
}

export interface WidgetResolverResult {
  ok: boolean;
  selectedText?: string;
  errorCode?:
    | "AMBIGUOUS_CHOICE"
    | "VALUE_NOT_COMMITTED"
    | "NO_NETWORK_CANDIDATES"
    | "TARGET_NOT_FOUND"
    | "WIDGET_NOT_CLICKABLE"
    | "POLICY_BLOCKED"
    | "UNKNOWN_WIDGET_PATTERN"
    | "HIERARCHICAL_NAV_FAILED"
    | "VIRTUAL_OPTION_NOT_FOUND"
    | "USER_INPUT_REQUIRED";
  candidates?: Array<{ label: string; value: string; score: number }>;
  suggestedNextAction?: string;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_ACTION_TIMEOUT_MS = 3_000;
const DEFAULT_NETWORK_WAIT_MS = 4_000;
const DEFAULT_NETWORK_SETTLE_MS = 600;

// ---------------------------------------------------------------------------
// Classification bias
// ---------------------------------------------------------------------------

/**
 * Decide the widget type before generic evidence-based classification.
 *
 * A cached widgetType always wins. Otherwise, for Workday "How Did You Hear
 * About Us?" source pickers we force `hierarchical_select`: the source dropdown
 * is parent→leaf (e.g. Job Board → Indeed), but classifying it while the
 * overlay is closed can misread it as a flat/text field. Returns `undefined`
 * when no bias applies and the caller should classify from live evidence.
 */
export function biasedWidgetType(
  platform: Platform,
  intent: WorkdayFieldIntent | "other" | undefined,
  cached: string | undefined
): import("../browser-agent/types.js").WidgetType | undefined {
  if (cached) return cached as import("../browser-agent/types.js").WidgetType;
  if (platform === "workday" && intent === "howDidYouHear") return "hierarchical_select";
  return undefined;
}

// ---------------------------------------------------------------------------
// Main resolver
// ---------------------------------------------------------------------------

/**
 * Try to resolve a typeahead/search-prompt widget using Click+Catch+Learn.
 *
 * When `errorCode === "NO_NETWORK_CANDIDATES"` the caller should fall back
 * to the existing virtual-list / DOM scanner.
 */
export async function resolveViaClickCatchLearn(
  input: WidgetResolverInput
): Promise<WidgetResolverResult> {
  const {
    page,
    fieldLocator,
    targetValue,
    platform,
    fieldLabel,
    schemaStore,
    negativeMemory,
    selectionLog,
  } = input;

  const intent = input.intent ?? "other";
  const searchText = input.searchText ?? targetValue;
  const actionTimeout = input.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const networkWaitMs = input.networkWaitMs ?? DEFAULT_NETWORK_WAIT_MS;
  const networkSettleMs = input.networkSettleMs ?? DEFAULT_NETWORK_SETTLE_MS;

  // ── Matching policy ───────────────────────────────────────────────────────
  const basePolicy = getPolicyForIntent(intent);
  const requiredToken = deriveRequiredToken(intent, targetValue);
  const policy: MatchingPolicy = requiredToken
    ? { ...basePolicy, requiredToken }
    : basePolicy;

  // ── Look up learned schema ────────────────────────────────────────────────
  const learnedSchema = schemaStore.getSchema(platform, fieldLabel);

  // ── Determine Enter strategy (consulting negative memory) ─────────────────
  const enterFailed = negativeMemory?.hasStrategyFailed(platform, fieldLabel, "search_with_enter") ?? false;
  const noEnterFailed = negativeMemory?.hasStrategyFailed(platform, fieldLabel, "search_without_enter") ?? false;

  // If BOTH Enter variants already failed this run, skip network capture entirely.
  if (enterFailed && noEnterFailed) {
    return writeLog(selectionLog, buildBlockedEntry(
      platform, fieldLabel, intent, targetValue, policy, [], "NO_NETWORK_CANDIDATES"
    ), {
      ok: false,
      errorCode: "NO_NETWORK_CANDIDATES",
      suggestedNextAction: "all known search strategies have failed this run; use virtual-list scan fallback",
    });
  }

  const requiresEnter =
    input.requiresEnter ??
    learnedSchema?.requiresEnter ??
    (!enterFailed && platform === "workday"); // Workday default is Enter, unless it has failed

  // ── Step 1: start network capture BEFORE opening the widget ──────────────
  const capture = new NetworkCapture(page);
  capture.start();

  // ── Step 2: click the field to open the widget ───────────────────────────
  try {
    await fieldLocator.click({ timeout: actionTimeout });
  } catch {
    capture.stop();
    negativeMemory?.recordFailure(platform, fieldLabel, "click_open_only");
    return writeLog(selectionLog, buildBlockedEntry(
      platform, fieldLabel, intent, targetValue, policy, [], "WIDGET_NOT_CLICKABLE"
    ), {
      ok: false,
      errorCode: "WIDGET_NOT_CLICKABLE",
      suggestedNextAction: "resolve the active overlay first",
    });
  }

  // ── Step 3: type search text into the FIELD-SCOPED search box ────────────
  // Never a global `.first()` searchBox — Workday education pages render many
  // searchBox inputs (school, field of study, skills) and a global lookup can
  // fill the wrong field.
  try {
    const platformConfig = getConfigForPlatform(platform);
    const sb = await resolveScopedSearchInput(page, fieldLocator, platformConfig);
    if (sb) {
      await sb.fill(searchText, { timeout: actionTimeout }).catch(() => {});
    } else {
      await page.keyboard.type(searchText, { delay: 25 });
    }
  } catch {
    // Typing failed — still wait for network responses (some fields prefetch).
  }

  // ── Step 4: press Enter if needed (skip if strategy is known-failed) ──────
  const usedEnter = requiresEnter && !enterFailed;
  const strategyUsed: WidgetStrategy = usedEnter ? "search_with_enter" : "search_without_enter";

  if (usedEnter) {
    await page.keyboard.press("Enter").catch(() => {});
  }

  // ── Step 5: wait for network responses ───────────────────────────────────
  const waitStart = Date.now();
  while (Date.now() - waitStart < networkWaitMs) {
    await page.waitForTimeout(80);
    if (capture.results.length > 0) {
      await page.waitForTimeout(networkSettleMs);
      break;
    }
  }

  // ── Step 6: collect captured responses ───────────────────────────────────
  const captured = capture.stop();

  if (captured.length === 0) {
    negativeMemory?.recordFailure(platform, fieldLabel, strategyUsed);
    return writeLog(selectionLog, buildBlockedEntry(
      platform, fieldLabel, intent, targetValue, policy, [], "NO_NETWORK_CANDIDATES"
    ), {
      ok: false,
      errorCode: "NO_NETWORK_CANDIDATES",
      suggestedNextAction: "use virtual-list scan fallback",
    });
  }

  // ── Step 7: deduplicate and rank candidates ───────────────────────────────
  const seen = new Set<string>();
  const allCandidates = captured.flatMap((r) =>
    r.candidates.filter((c) => {
      const key = c.label.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
  );

  const ranked = rankCandidates(targetValue, allCandidates.map((c) => c.label));
  const topFive = ranked.slice(0, 5).map((r) => ({ label: r.text, score: r.score }));

  if (ranked.length === 0) {
    negativeMemory?.recordFailure(platform, fieldLabel, strategyUsed);
    await schemaStore.recordFailure(platform, fieldLabel, captured[0]?.urlPattern ?? "unknown");
    return writeLog(selectionLog, {
      ts: new Date().toISOString(),
      platform, fieldLabel: fieldLabel.toLowerCase(), fieldIntent: String(intent),
      desiredValue: targetValue, matchingPolicy: policy.mode,
      requiredToken: policy.requiredToken,
      candidates: topFive, chosenCandidate: null, chosenScore: null,
      verificationResult: "not_applicable", errorCode: "TARGET_NOT_FOUND",
    }, {
      ok: false,
      errorCode: "TARGET_NOT_FOUND",
      suggestedNextAction: "the runtime will retry with virtual-list scan or a different search term",
    });
  }

  // ── Step 8: apply matching policy (replaces bare autoSelect) ─────────────
  const chosen = applyPolicy(policy, targetValue, allCandidates.map((c) => c.label));

  if (!chosen) {
    // Policy blocked — either no confident match, required token absent, or
    // configured_only with no exact match.
    const isAmbiguous = ranked[0].score >= 0.50; // candidates exist but policy rejects them
    const errorCode = isAmbiguous ? "AMBIGUOUS_CHOICE" : "POLICY_BLOCKED";

    const topCandidates = ranked.slice(0, 5).map((r) => ({
      label: r.text,
      value: allCandidates.find((c) => c.label.toLowerCase() === r.text.toLowerCase())?.value ?? "",
      score: r.score,
    }));

    return writeLog(selectionLog, {
      ts: new Date().toISOString(),
      platform, fieldLabel: fieldLabel.toLowerCase(), fieldIntent: String(intent),
      desiredValue: targetValue, matchingPolicy: policy.mode,
      requiredToken: policy.requiredToken,
      candidates: topFive, chosenCandidate: null, chosenScore: null,
      verificationResult: "not_applicable", errorCode,
    }, {
      ok: false,
      errorCode,
      candidates: topCandidates,
      suggestedNextAction:
        errorCode === "POLICY_BLOCKED"
          ? `policy ${policy.mode} rejected all candidates${policy.requiredToken ? ` — required token "${policy.requiredToken}" not found in any candidate` : ""}`
          : "provide a more specific option label from the visible candidates",
    });
  }

  // ── Step 9: click the matching VISIBLE UI option ──────────────────────────
  const chosenScore = ranked.find((r) => r.text === chosen)?.score ?? null;
  let committed = await clickVisibleOption(page, chosen, actionTimeout);

  // ── Step 9b: ONE bounded mount attempt for virtualized API-backed lists ──
  // The chosen network candidate may not be mounted in a ReactVirtualized list
  // after a broad search. Type the exact chosen label into the SCOPED field
  // input to filter/mount it, then retry the click exactly once. This is a
  // single bounded attempt — never a loop.
  if (!committed) {
    const mounted = await mountChosenOption(
      page, fieldLocator, chosen, getConfigForPlatform(platform), actionTimeout
    );
    if (mounted) {
      committed = await clickVisibleOption(page, chosen, actionTimeout);
    }
  }

  if (!committed) {
    negativeMemory?.recordFailure(platform, fieldLabel, strategyUsed);
    await schemaStore.recordFailure(platform, fieldLabel, captured[0]?.urlPattern ?? "unknown");
    const topCandidates = ranked.slice(0, 5).map((r) => ({
      label: r.text,
      value: allCandidates.find((c) => c.label.toLowerCase() === r.text.toLowerCase())?.value ?? "",
      score: r.score,
    }));
    return writeLog(selectionLog, {
      ts: new Date().toISOString(),
      platform, fieldLabel: fieldLabel.toLowerCase(), fieldIntent: String(intent),
      desiredValue: targetValue, matchingPolicy: policy.mode,
      requiredToken: policy.requiredToken,
      candidates: topFive, chosenCandidate: chosen, chosenScore,
      verificationResult: "not_committed", errorCode: "VIRTUAL_OPTION_NOT_FOUND",
    }, {
      ok: false,
      errorCode: "VIRTUAL_OPTION_NOT_FOUND",
      candidates: topCandidates,
      suggestedNextAction: `chosen option "${chosen}" was found in the API response but could not be mounted in the virtualized list after one bounded search attempt`,
    });
  }

  // ── Step 10: learn the schema ─────────────────────────────────────────────
  const bestCapture = pickBestCapture(captured, chosen);
  let verificationResult: SelectionLogEntry["verificationResult"] = "committed";
  if (bestCapture) {
    await schemaStore.recordSuccess({
      platform,
      fieldLabel,
      endpointPattern: bestCapture.urlPattern,
      method: "GET",
      candidatePath: bestCapture.candidatePath,
      labelField: bestCapture.labelField,
      valueField: bestCapture.valueField,
      requiresEnter: usedEnter,
    });
    verificationResult = "schema_saved";
  }

  // ── Step 11: write selection log ─────────────────────────────────────────
  await selectionLog?.append({
    ts: new Date().toISOString(),
    platform,
    fieldLabel: fieldLabel.toLowerCase(),
    fieldIntent: String(intent),
    desiredValue: targetValue,
    matchingPolicy: policy.mode,
    requiredToken: policy.requiredToken,
    candidates: topFive,
    chosenCandidate: chosen,
    chosenScore,
    verificationResult,
  }).catch(() => {});

  return { ok: true, selectedText: chosen };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildBlockedEntry(
  platform: string,
  fieldLabel: string,
  intent: WorkdayFieldIntent | "other",
  targetValue: string,
  policy: MatchingPolicy,
  candidates: Array<{ label: string; score: number }>,
  errorCode: string
): SelectionLogEntry {
  return {
    ts: new Date().toISOString(),
    platform,
    fieldLabel: fieldLabel.toLowerCase(),
    fieldIntent: String(intent),
    desiredValue: targetValue,
    matchingPolicy: policy.mode,
    requiredToken: policy.requiredToken,
    candidates,
    chosenCandidate: null,
    chosenScore: null,
    verificationResult: "not_applicable",
    errorCode,
  };
}

/** Write a log entry (if log is provided) then return the result unchanged. */
async function writeLog<T>(
  selectionLog: SelectionLog | undefined,
  entry: SelectionLogEntry,
  result: T
): Promise<T> {
  await selectionLog?.append(entry).catch(() => {});
  return result;
}

/**
 * Click the visible option whose accessible name best matches `label`.
 * Never uses `.first()` blindly when multiple candidates match.
 */
async function clickVisibleOption(
  page: Page,
  label: string,
  timeoutMs: number
): Promise<boolean> {
  // Strategy 1: getByRole("option", { name, exact:false }) — exact count check
  const byName = page.getByRole("option", { name: label, exact: false });
  const nameCount = await byName.count().catch(() => 0);
  if (nameCount === 1) {
    try {
      await byName.first().click({ timeout: timeoutMs });
      return true;
    } catch { /* fall through */ }
  }
  if (nameCount > 1) {
    const exact = page.getByRole("option", { name: label, exact: true });
    if ((await exact.count().catch(() => 0)) === 1) {
      try {
        await exact.first().click({ timeout: timeoutMs });
        return true;
      } catch { /* fall through */ }
    }
  }

  // Strategy 2: generic option/menuItem locator filtered by text content
  const byText = page
    .locator('[role="option"], [data-automation-id="menuItem"]')
    .filter({ hasText: label });
  const textCount = await byText.count().catch(() => 0);
  if (textCount === 1) {
    try {
      await byText.first().click({ timeout: timeoutMs });
      return true;
    } catch { /* fall through */ }
  }
  if (textCount > 1) {
    const exactText = page
      .locator('[role="option"], [data-automation-id="menuItem"]')
      .filter({ hasText: new RegExp(`^${escapeRegex(label)}$`) });
    if ((await exactText.count().catch(() => 0)) >= 1) {
      try {
        await exactText.first().click({ timeout: timeoutMs });
        return true;
      } catch { /* fall through */ }
    }
  }

  return false;
}

/**
 * ONE bounded attempt to mount a chosen option in a virtualized list.
 *
 * Types the exact chosen label into the field-scoped search input, presses
 * Enter, and waits for the option to become visible. If it does not appear,
 * conditionally clicks a stable search button once and waits again. Returns
 * whether the option is now visible/mountable. Never loops.
 */
async function mountChosenOption(
  page: Page,
  fieldLocator: Locator,
  label: string,
  config: ReturnType<typeof getConfigForPlatform>,
  timeoutMs: number
): Promise<boolean> {
  const scoped = await resolveScopedSearchInput(page, fieldLocator, config);
  if (!scoped) return false;

  // Re-type the exact chosen label so the virtual list filters down to it.
  try {
    await scoped.fill("", { timeout: timeoutMs }).catch(() => {});
    await scoped.fill(label, { timeout: timeoutMs });
  } catch {
    return false;
  }
  await scoped.press("Enter").catch(() => {});

  if (await waitForOptionVisible(page, label, Math.min(timeoutMs, 1500))) return true;

  // Conditional: click a stable search button once, then wait again.
  const buttonSelectors = (config.searchBehavior?.searchButtonSelectors ?? []).filter(isStableSelector);
  for (const sel of buttonSelectors) {
    const btns = page.locator(sel);
    const count = await btns.count().catch(() => 0);
    let clicked = false;
    for (let i = count - 1; i >= 0; i--) {
      const btn = btns.nth(i);
      if (await btn.isVisible().catch(() => false)) {
        await btn.click({ timeout: timeoutMs }).catch(() => {});
        clicked = true;
        break;
      }
    }
    if (clicked) break;
  }

  return waitForOptionVisible(page, label, Math.min(timeoutMs, 1500));
}

/** Poll until an option with the given accessible name/text is visible. */
async function waitForOptionVisible(page: Page, label: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const byName = page.getByRole("option", { name: label, exact: false });
    if (await byName.first().isVisible().catch(() => false)) return true;
    const byText = page
      .locator('[role="option"], [data-automation-id="menuItem"], [data-automation-id="promptOption"]')
      .filter({ hasText: label });
    if (await byText.first().isVisible().catch(() => false)) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

function pickBestCapture(
  captured: CapturedResponse[],
  chosen: string
): CapturedResponse | undefined {
  const lower = chosen.toLowerCase();
  return (
    captured.find((r) => r.candidates.some((c) => c.label.toLowerCase() === lower)) ??
    captured[0]
  );
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// WidgetResolver interface — injected into OrchestratorParams
// ---------------------------------------------------------------------------

/**
 * The interface the orchestrator uses to delegate search-prompt resolution
 * to the Playwright-native Click+Catch+Learn flow.
 *
 * Returning `null` means the resolver cannot handle this field (e.g., engine
 * is CDP, no Page available, or NO_NETWORK_CANDIDATES). The caller falls back
 * to the legacy CDP path.
 */
export interface WidgetResolver {
  resolveSearchPrompt(opts: {
    fieldRef: string;
    fieldLabel: string;
    targetValue: string;
    searchText?: string;
    platform: Platform;
    /** Optional — used to look up the correct matching policy. */
    intent?: WorkdayFieldIntent | "other";
  }): Promise<WidgetResolverResult | null>;

  /**
   * Generic widget resolution: classifies the widget at runtime, dispatches
   * to the appropriate resolver (flat_select, hierarchical_select,
   * remote_search_select, etc.), and returns the result.
   * Returns null when the Playwright engine is not available.
   */
  resolveWidget?(opts: {
    fieldRef: string;
    fieldLabel: string;
    targetValue: string;
    searchText?: string;
    platform: Platform;
    intent?: WorkdayFieldIntent | "other";
    parentHints?: string[];
  }): Promise<WidgetResolverResult | null>;
}

/**
 * Create a WidgetResolver bound to a live Playwright Page.
 * Used by engine-runner.ts when the Playwright engine is active.
 */
export function createPlaywrightWidgetResolver(
  page: Page,
  schemaStore: WidgetSchemaStore,
  opts?: {
    negativeMemory?: NegativeMemory;
    selectionLog?: SelectionLog;
    /** Sink for explicit widget events (e.g. NO_NETWORK_CANDIDATES). */
    onEvent?: (event: Record<string, any>) => void;
  }
): WidgetResolver {
  return {
    async resolveSearchPrompt(resolveOpts) {
      const fieldLocator = page.locator(resolveOpts.fieldRef).first();
      const isVisible = await fieldLocator.isVisible().catch(() => false);
      if (!isVisible) return null;

      const result = await resolveViaClickCatchLearn({
        page,
        fieldLocator,
        targetValue: resolveOpts.targetValue,
        searchText: resolveOpts.searchText,
        platform: resolveOpts.platform,
        fieldLabel: resolveOpts.fieldLabel,
        intent: resolveOpts.intent,
        schemaStore,
        negativeMemory: opts?.negativeMemory,
        selectionLog: opts?.selectionLog,
      });

      // NO_NETWORK_CANDIDATES must NOT silently disappear. Log it as an
      // explicit event, then signal fallback to the next deterministic
      // strategy (virtual-list scan) by returning null. The caller bounds
      // this — it is one explicit, logged transition, not a hidden loop.
      if (result.errorCode === "NO_NETWORK_CANDIDATES") {
        opts?.onEvent?.({
          type: "widget_no_network_candidates",
          fieldLabel: resolveOpts.fieldLabel,
          fieldIntent: resolveOpts.intent ?? "other",
          platform: resolveOpts.platform,
          fallback: "virtual_list_scan",
          suggestedNextAction: result.suggestedNextAction,
        });
        return null;
      }

      return result;
    },

    async resolveWidget(resolveOpts) {
      const fieldLocator = page.locator(resolveOpts.fieldRef).first();
      const isVisible = await fieldLocator.isVisible().catch(() => false);
      if (!isVisible) return null;

      const config = getConfigForPlatform(resolveOpts.platform);

      // ── 1. Check schema store for cached classification ──────────────
      const cachedSchema = resolveOpts.intent && resolveOpts.intent !== "other"
        ? schemaStore.getSchemaBySignature(
            resolveOpts.platform,
            resolveOpts.intent,
            undefined
          )
        : undefined;

      // Cached widgetType wins; otherwise apply a platform/intent bias (e.g.
      // Workday howDidYouHear → hierarchical_select) before live classification.
      let widgetType = biasedWidgetType(
        resolveOpts.platform,
        resolveOpts.intent,
        cachedSchema?.widgetType
      );

      // ── 2. Classify the widget from live evidence ────────────────────
      if (!widgetType) {
        const evidence = await collectWidgetEvidence(
          page, fieldLocator, resolveOpts.fieldLabel,
          resolveOpts.intent, config
        );
        const classification = classifyWidget(evidence);
        widgetType = classification.widgetType;

        opts?.onEvent?.({
          type: "widget_classified",
          fieldLabel: resolveOpts.fieldLabel,
          widgetType: classification.widgetType,
          confidence: classification.confidence,
          reason: classification.reason,
        });
      }

      // ── 3. Resolve parent hints for hierarchical select ──────────────
      let parentHints = resolveOpts.parentHints ?? [];
      if (
        widgetType === "hierarchical_select" &&
        parentHints.length === 0 &&
        config.sourceParentHints
      ) {
        const key = resolveOpts.targetValue.toLowerCase();
        parentHints = config.sourceParentHints[key] ?? [];
      }

      // ── 4. Dispatch to the appropriate resolver ──────────────────────
      let result: WidgetResolverResult;

      switch (widgetType) {
        case "hierarchical_select":
          result = await resolveHierarchicalSelect({
            page,
            fieldLocator,
            desiredValue: resolveOpts.targetValue,
            parentHints,
            config,
            intent: resolveOpts.intent,
            schemaStore,
          });
          break;

        case "flat_select":
          result = await resolveFlatSelect({
            page,
            fieldLocator,
            desiredValue: resolveOpts.targetValue,
            config,
            intent: resolveOpts.intent,
          });
          break;

        case "remote_search_select":
          // Delegate to the existing Click+Catch+Learn flow
          result = await resolveViaClickCatchLearn({
            page,
            fieldLocator,
            targetValue: resolveOpts.targetValue,
            searchText: resolveOpts.searchText,
            platform: resolveOpts.platform,
            fieldLabel: resolveOpts.fieldLabel,
            intent: resolveOpts.intent,
            schemaStore,
            negativeMemory: opts?.negativeMemory,
            selectionLog: opts?.selectionLog,
          });
          break;

        case "virtualized_select":
          // For now, delegate to remote_search_select (which handles
          // network interception for typeahead) — the existing
          // virtual-list.ts flow is the fallback path from the caller.
          result = await resolveViaClickCatchLearn({
            page,
            fieldLocator,
            targetValue: resolveOpts.targetValue,
            searchText: resolveOpts.searchText,
            platform: resolveOpts.platform,
            fieldLabel: resolveOpts.fieldLabel,
            intent: resolveOpts.intent,
            schemaStore,
            negativeMemory: opts?.negativeMemory,
            selectionLog: opts?.selectionLog,
          });
          break;

        case "text":
        case "radio_group":
        case "checkbox_group":
        case "multi_select_chips":
        case "file_upload":
          // These types are handled by the orchestrator's executeFieldAction
          // before reaching the widget resolver. Return null to signal fallback.
          return null;

        default:
          // Stub resolver for unimplemented types
          result = resolveStub(
            widgetType as any,
            resolveOpts.fieldLabel,
            `classified as ${widgetType}`
          );
          break;
      }

      // ── 5. Save to schema store on success ───────────────────────────
      if (result.ok && resolveOpts.intent && resolveOpts.intent !== "other") {
        try {
          await schemaStore.recordSuccess({
            platform: resolveOpts.platform,
            fieldLabel: resolveOpts.fieldLabel,
            endpointPattern: `widget://${widgetType}`,
            method: "WIDGET",
            candidatePath: "",
            labelField: "",
            valueField: "",
            requiresEnter: config.searchBehavior?.defaultRequiresEnter ?? false,
            widgetType,
            resolverType: widgetType,
            fieldIntent: resolveOpts.intent,
            successfulOptionPath: parentHints.length > 0
              ? [...parentHints, resolveOpts.targetValue]
              : [resolveOpts.targetValue],
            lastVerifiedAt: new Date().toISOString(),
          });
        } catch { /* best-effort schema save */ }
      }

      return result;
    },
  };
}
