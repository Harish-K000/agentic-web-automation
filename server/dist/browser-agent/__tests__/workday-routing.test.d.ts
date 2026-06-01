/**
 * Task C — Workday intent routing.
 *
 *   - phoneCountryCode: try the Playwright widget resolver (network-backed)
 *     first, fall back to the legacy virtual-list selectPhoneCode() only when
 *     the resolver signals NO_NETWORK_CANDIDATES (returns null).
 *   - howDidYouHear: bias to hierarchical_select for Workday BEFORE generic
 *     classification, so a closed source dropdown is not misread as flat/text.
 *   - degree: evidence-based (flat-or-remote) via the generic widget dispatcher
 *     rather than a hard-coded search prompt.
 */
export {};
