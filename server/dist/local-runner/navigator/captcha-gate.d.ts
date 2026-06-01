/**
 * CAPTCHA gate — stealth-only policy (no automated solving).
 *
 * When the navigator hits a CAPTCHA / human-verification challenge, it pauses
 * and asks the human to solve it in the visible Chrome window, polling the page
 * until the challenge clears (then resumes autonomously) or a timeout elapses.
 */
import type { ActiveLayer } from "../../browser-agent/types.js";
import type { HandlerResult } from "./navigator.js";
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
/**
 * Block until the CAPTCHA on the current page is solved (signal disappears) or
 * the timeout elapses. Never attempts to solve the challenge itself.
 */
export declare function captchaGate(layer: ActiveLayer, deps: CaptchaGateDeps): Promise<HandlerResult>;
