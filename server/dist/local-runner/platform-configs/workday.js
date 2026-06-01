/**
 * Workday Platform Config
 *
 * Full selector and signal configuration for Workday ATS forms.
 * All selectors use stable data-automation-id / data-uxi-* / role-based
 * anchors — never hashed CSS classes or positional selectors.
 */
export const workdayConfig = {
    searchInputSelectors: [
        "#source--source",
        'input[data-automation-id="searchBox"]',
        'input[data-uxi-widget-type="selectinput"]',
        '[role="combobox"] input',
        'input[aria-autocomplete="list"]',
    ],
    optionSelectors: [
        '[data-automation-id="promptOption"]',
        '[role="option"]',
        '[data-automation-id="menuItem"]',
    ],
    parentSignals: [
        '[data-uxi-multiselectlistitem-type="2"]',
    ],
    leafSignals: [
        '[data-uxi-multiselectlistitem-type="1"]',
    ],
    backButtonSelector: '[data-automation-id="backButton"]',
    overlaySelectors: [
        '[data-automation-id="activeListContainer"]',
        '[role="listbox"]',
        ".ReactVirtualized__List",
    ],
    selectedValueSelectors: [
        '[data-automation-id="selectedItem"]',
        '[data-automation-id="selectedItemList"]',
        "[data-automation-label]",
        '[data-automation-id="promptSelectionLabel"]',
    ],
    sourceParentHints: {
        "indeed": ["Job Board", "Job Site", "Career Site"],
        "linkedin": ["Social Media", "Job Board", "Professional Network"],
        "glassdoor": ["Job Board", "Job Site", "Career Site"],
        "monster": ["Job Board", "Job Site"],
        "ziprecruiter": ["Job Board", "Job Site"],
        "handshake": ["Job Board", "Career Site", "Campus"],
        "google": ["Search Engine", "Job Board", "Internet Search"],
        "facebook": ["Social Media"],
        "instagram": ["Social Media"],
        "twitter": ["Social Media"],
        "x": ["Social Media"],
        "tiktok": ["Social Media"],
        "youtube": ["Social Media"],
        "referral": ["Employee Referral", "Referral"],
        "career fair": ["Career Fair", "Event", "Campus"],
        "campus": ["Campus", "Career Fair", "University"],
        "university": ["Campus", "University", "Career Fair"],
        "company website": ["Company Website", "Career Page"],
        "career page": ["Company Website", "Career Page"],
        "recruiter": ["Recruiter", "Agency", "Staffing"],
        "agency": ["Recruiter", "Agency", "Staffing"],
        "newspaper": ["Print", "Newspaper", "Publication"],
        "job fair": ["Career Fair", "Event"],
        "dice": ["Job Board", "Job Site"],
        "angellist": ["Job Board", "Startup"],
        "wellfound": ["Job Board", "Startup"],
        "stackoverflow": ["Job Board", "Technology"],
        "github": ["Job Board", "Technology"],
        "other": ["Other"],
    },
    searchBehavior: {
        defaultRequiresEnter: true,
        optionSettleTimeoutMs: 5000,
        searchSettleMs: 800,
        searchButtonSelectors: [
            'button[data-automation-id="promptSearchButton"]',
            '[aria-label="Search"]'
        ],
    },
};
