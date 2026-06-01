/**
 * Field-scoped search input resolution (Workday multi-searchbox regression).
 *
 * Workday education pages render several `data-automation-id="searchBox"` inputs
 * on the same page (school, field of study, skills, source, phone). A global
 * `input[data-automation-id="searchBox"]`.first() lookup can fill the WRONG
 * field. resolveScopedSearchInput() must always resolve the search input that
 * belongs to the target field, never a sibling field's box.
 */
export {};
