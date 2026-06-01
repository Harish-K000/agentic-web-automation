/**
 * Platform Config Stubs
 *
 * Minimal platform configs for Greenhouse, Lever, Ashby, iCIMS, and
 * SmartRecruiters. These extend the generic config with any known
 * platform-specific selectors. Most are intentionally sparse — the
 * generic resolver still works via standard aria/role attributes.
 *
 * As real platform-specific patterns are discovered, they should be
 * moved into their own config files (like workday.ts).
 */
import type { PlatformWidgetConfig } from "./types.js";
export declare const greenhouseConfig: PlatformWidgetConfig;
export declare const leverConfig: PlatformWidgetConfig;
export declare const ashbyConfig: PlatformWidgetConfig;
export declare const icimsConfig: PlatformWidgetConfig;
export declare const smartrecruitersConfig: PlatformWidgetConfig;
