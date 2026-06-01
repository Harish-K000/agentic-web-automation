/**
 * Platform Config Registry
 *
 * Single entry point for looking up the PlatformWidgetConfig for any
 * supported platform. New platforms are registered here.
 */
import type { Platform } from "../../browser-agent/types.js";
import type { PlatformWidgetConfig } from "./types.js";
/**
 * Look up the widget selector/signal config for a platform.
 * Returns the generic config as fallback for unknown platforms.
 */
export declare function getConfigForPlatform(platform: Platform | string): PlatformWidgetConfig;
export type { PlatformWidgetConfig };
