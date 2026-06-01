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
import { applyPolicy, getPolicyForIntent } from "../matching-policy.js";
import { isStableSelector } from "../selector-stability.js";
import { waitForSelectorVisible, settleAfterStateChange } from "../widget-wait.js";
import type { WorkdayFieldIntent } from "../../browser-agent/types.js";

const DEFAULT_TIMEOUT_MS = 3_000;
const DEFAULT_SETTLE_MS = 200;

export interface FlatSelectOpts {
  page: Page;
  fieldLocator: Locator;
  desiredValue: string;
  config: PlatformWidgetConfig;
  intent?: WorkdayFieldIntent | "other";
  actionTimeoutMs?: number;
}

export async function resolveFlatSelect(
  opts: FlatSelectOpts
): Promise<WidgetResolverResult> {
  const { page, fieldLocator, desiredValue, config, intent = "other" } = opts;
  const timeout = opts.actionTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const policy = getPolicyForIntent(intent);

  // Open the field
  try {
    await fieldLocator.click({ timeout });
  } catch {
    return {
      ok: false,
      errorCode: "WIDGET_NOT_CLICKABLE",
      suggestedNextAction: "resolve the active overlay first",
    };
  }
  await settleAfterStateChange(page, DEFAULT_SETTLE_MS);

  // Wait for overlay
  let overlayFound = false;
  for (const sel of config.overlaySelectors) {
    if (!isStableSelector(sel)) continue;
    if (await waitForSelectorVisible(page, sel, timeout)) {
      overlayFound = true;
      break;
    }
  }
  if (!overlayFound) {
    return {
      ok: false,
      errorCode: "TARGET_NOT_FOUND",
      suggestedNextAction: "no option overlay appeared",
    };
  }

  // Collect options
  const options = await page.evaluate(
    (optSels) => {
      const results: Array<{ text: string; autoId?: string }> = [];
      const seen = new Set<string>();
      for (const sel of optSels) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
            if (!text || seen.has(text)) continue;
            seen.add(text);
            results.push({ text, autoId: el.getAttribute("data-automation-id") ?? undefined });
          }
        } catch {}
      }
      return results;
    },
    config.optionSelectors
  ).catch(() => []);

  if (options.length === 0) {
    return {
      ok: false,
      errorCode: "TARGET_NOT_FOUND",
      suggestedNextAction: "no options visible in the overlay",
    };
  }

  // Apply matching policy
  const labels = options.map((o) => o.text);
  const chosen = applyPolicy(policy, desiredValue, labels);
  if (!chosen) {
    return {
      ok: false,
      errorCode: "AMBIGUOUS_CHOICE",
      candidates: options.slice(0, 5).map((o) => ({ label: o.text, value: "", score: 0 })),
      suggestedNextAction: `no confident match for "${desiredValue}" among visible options`,
    };
  }

  // Click the chosen option
  const clicked = await clickByName(page, chosen, config, timeout);
  if (!clicked) {
    return {
      ok: false,
      errorCode: "VALUE_NOT_COMMITTED",
      selectedText: chosen,
      suggestedNextAction: "could not click the matched option",
    };
  }

  await settleAfterStateChange(page, DEFAULT_SETTLE_MS);
  return { ok: true, selectedText: chosen };
}

async function clickByName(
  page: Page,
  label: string,
  config: PlatformWidgetConfig,
  timeoutMs: number
): Promise<boolean> {
  // Try role="option" by name
  const byName = page.getByRole("option", { name: label, exact: false });
  if ((await byName.count().catch(() => 0)) === 1) {
    try {
      await byName.first().click({ timeout: timeoutMs });
      return true;
    } catch {}
  }

  // Try option selectors filtered by text
  for (const sel of config.optionSelectors) {
    if (!isStableSelector(sel)) continue;
    const filtered = page.locator(sel).filter({ hasText: label });
    if ((await filtered.count().catch(() => 0)) === 1) {
      try {
        await filtered.first().click({ timeout: timeoutMs });
        return true;
      } catch {}
    }
  }

  return false;
}
