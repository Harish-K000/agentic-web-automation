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
import { genericConfig } from "./generic.js";

export const greenhouseConfig: PlatformWidgetConfig = {
  ...genericConfig,
  optionSelectors: [
    '[role="option"]',
    '[role="menuitem"]',
    "li.select-option",
  ],
  overlaySelectors: [
    '[role="listbox"]',
    ".select__menu",
  ],
};

export const leverConfig: PlatformWidgetConfig = {
  ...genericConfig,
};

export const ashbyConfig: PlatformWidgetConfig = {
  ...genericConfig,
};

export const icimsConfig: PlatformWidgetConfig = {
  ...genericConfig,
  searchInputSelectors: [
    ...genericConfig.searchInputSelectors,
    'input[id*="search"]',
  ],
};

export const smartrecruitersConfig: PlatformWidgetConfig = {
  ...genericConfig,
};
