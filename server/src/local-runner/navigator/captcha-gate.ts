/**
 * CAPTCHA gate — stealth-only policy (no automated solving).
 *
 * When the navigator hits a CAPTCHA / human-verification challenge, it pauses
 * and asks the human to solve it in the visible Chrome window, polling the page
 * until the challenge clears (then resumes autonomously) or a timeout elapses.
 */

import type { ActiveLayer } from "../../browser-agent/types.js";
import type { HandlerResult } from "./navigator.js";
import { hasCaptchaSignal } from "./page-classifier.js";

export interface CaptchaGateDeps {
  snapshot: () => Promise<ActiveLayer>;
  onEvent?: (phase: string, detail?: Record<string, any>) => void;
  onLive?: (patch: Record<string, any>) => void;
  signal?: AbortSignal;
  /** Max time to wait for a human solve (default 180s). */
  timeoutMs?: number;
  /** Poll interval (default 2s). */
  pollMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Block until the CAPTCHA on the current page is solved (signal disappears) or
 * the timeout elapses. Never attempts to solve the challenge itself.
 */
export async function captchaGate(layer: ActiveLayer, deps: CaptchaGateDeps): Promise<HandlerResult> {
  const timeoutMs = deps.timeoutMs ?? 180_000;
  const pollMs = deps.pollMs ?? 2_000;
  const start = Date.now();

  deps.onEvent?.("autopilot:captcha_wait", { url: layer.url, timeoutMs });
  deps.onLive?.({ phase: "captcha_wait", status: "waiting_for_human", url: layer.url });
  // eslint-disable-next-line no-console
  console.error(
    `[autopilot] CAPTCHA detected at ${layer.url}\n` +
      `[autopilot] Please solve it in the visible Chrome window. Waiting up to ${Math.round(timeoutMs / 1000)}s…`
  );

  while (Date.now() - start < timeoutMs) {
    if (deps.signal?.aborted) {
      return { ok: false, blocker: { errorCode: "USER_INPUT_REQUIRED", message: "Aborted while waiting for CAPTCHA." } };
    }
    await sleep(pollMs);
    let after: ActiveLayer;
    try {
      after = await deps.snapshot();
    } catch {
      continue;
    }
    if (!hasCaptchaSignal(after)) {
      deps.onEvent?.("autopilot:captcha_cleared", { url: after.url, waitedMs: Date.now() - start });
      deps.onLive?.({ phase: "captcha_cleared", status: "running" });
      return { ok: true };
    }
  }

  deps.onEvent?.("autopilot:captcha_timeout", { url: layer.url });
  return {
    ok: false,
    blocker: {
      errorCode: "USER_INPUT_REQUIRED",
      message: `CAPTCHA was not solved within ${Math.round(timeoutMs / 1000)}s. Solve it in the Chrome window and re-run.`,
    },
  };
}
