/**
 * Stealth helpers for the CDP engine.
 *
 * Two low-risk, high-value measures (we attach to the user's REAL Chrome, so
 * the fingerprint is already genuine — no spoofing needed):
 *
 *  1. CDP `Runtime.enable` leak avoidance — handled in browser.ts by simply NOT
 *     calling Runtime.enable when stealth is on. `Runtime.evaluate` works
 *     without it, and skipping it removes the `Runtime.consoleAPICalled`
 *     detection signal that Cloudflare/DataDome look for, while keeping
 *     main-world execution so element refs (window.__hanziLocalRefs) still work.
 *
 *  2. Human-like behavior — jittered mouse movement before clicks + randomized
 *     short delays, so interaction timing/trajectory doesn't look robotic.
 */

import type { CdpSession } from "./cdp.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A short, randomized human-like delay (ms). */
export function humanDelay(minMs = 40, maxMs = 160): Promise<void> {
  return sleep(minMs + Math.random() * Math.max(0, maxMs - minMs));
}

export interface MouseMoveOptions {
  /** Number of interpolation steps (default 5). */
  steps?: number;
  /** Optional starting point; defaults to a jittered point near the target. */
  fromX?: number;
  fromY?: number;
}

/**
 * Move the mouse to (x, y) along a jittered multi-step path via CDP, so the
 * pointer trajectory looks human rather than a single teleport-then-click.
 */
export async function moveMouseTo(cdp: CdpSession, x: number, y: number, opts: MouseMoveOptions = {}): Promise<void> {
  const steps = Math.max(1, opts.steps ?? 5);
  const startX = opts.fromX ?? Math.max(0, x - 45 + Math.random() * 25);
  const startY = opts.fromY ?? Math.max(0, y - 35 + Math.random() * 25);

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const jitter = i < steps ? (Math.random() - 0.5) * 5 : 0;
    const nx = Math.round(startX + (x - startX) * t + jitter);
    const ny = Math.round(startY + (y - startY) * t + jitter);
    try {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: nx, y: ny });
    } catch {
      return; // never let a stealth move abort the real action
    }
    await sleep(8 + Math.random() * 22);
  }
}
