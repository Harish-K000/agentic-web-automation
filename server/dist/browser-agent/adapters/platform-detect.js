/**
 * Platform Detection
 *
 * Identifies the ATS/platform based on URL and DOM signals.
 * This enables the orchestrator to use the right adapter.
 */
export function detectPlatform(url, domText) {
    const host = (() => {
        try {
            return new URL(url).hostname.toLowerCase();
        }
        catch {
            return url.toLowerCase();
        }
    })();
    // Workday: myworkdayjobs.com or myworkday.com
    if (host.includes("myworkdayjobs.com") || host.includes("myworkday.com")) {
        return "workday";
    }
    // Workday DOM signals (for when URL is wrong or incomplete)
    if (domText.includes("data-automation-id") &&
        (domText.includes("data-uxi-widget-type") ||
            domText.includes("workday") ||
            domText.includes("wd5.myworkdayjobs"))) {
        return "workday";
    }
    // Greenhouse: greenhouse.io or boards.greenhouse.io
    if (host.includes("greenhouse.io")) {
        return "greenhouse";
    }
    // Lever: lever.co
    if (host.includes("lever.co")) {
        return "lever";
    }
    // Ashby: ashbyhq.com
    if (host.includes("ashbyhq.com")) {
        return "ashby";
    }
    // iCIMS: icims.com
    if (host.includes("icims.com")) {
        return "icims";
    }
    // SmartRecruiters: smartrecruiters.com
    if (host.includes("smartrecruiters.com")) {
        return "smartrecruiters";
    }
    return "generic";
}
