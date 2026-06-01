/**
 * Platform Detection
 *
 * Identifies the ATS/platform based on URL and DOM signals.
 * This enables the orchestrator to use the right adapter.
 */
import type { Platform } from "../types.js";
export declare function detectPlatform(url: string, domText: string): Platform;
