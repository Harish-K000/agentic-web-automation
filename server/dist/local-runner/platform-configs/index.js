/**
 * Platform Config Registry
 *
 * Single entry point for looking up the PlatformWidgetConfig for any
 * supported platform. New platforms are registered here.
 */
import { workdayConfig } from "./workday.js";
import { genericConfig } from "./generic.js";
import { greenhouseConfig, leverConfig, ashbyConfig, icimsConfig, smartrecruitersConfig, } from "./stubs.js";
const REGISTRY = {
    workday: workdayConfig,
    greenhouse: greenhouseConfig,
    lever: leverConfig,
    ashby: ashbyConfig,
    icims: icimsConfig,
    smartrecruiters: smartrecruitersConfig,
    generic: genericConfig,
};
/**
 * Look up the widget selector/signal config for a platform.
 * Returns the generic config as fallback for unknown platforms.
 */
export function getConfigForPlatform(platform) {
    return REGISTRY[platform] ?? genericConfig;
}
