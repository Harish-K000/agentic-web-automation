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
/** A short, randomized human-like delay (ms). */
export declare function humanDelay(minMs?: number, maxMs?: number): Promise<void>;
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
export declare function moveMouseTo(cdp: CdpSession, x: number, y: number, opts?: MouseMoveOptions): Promise<void>;
