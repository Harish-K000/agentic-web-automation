/**
 * resolveViaClickCatchLearn must type into the TARGET field's search box, not a
 * sibling field's box, when several searchBox inputs exist on the page.
 *
 * Regression for the global `input[data-automation-id="searchBox"]`.first()
 * lookup that could fill the School box when resolving Field of Study.
 */
export {};
