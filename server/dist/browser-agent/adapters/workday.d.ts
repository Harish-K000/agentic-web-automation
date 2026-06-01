/**
 * Generic Workday Adapter
 *
 * Works across ALL Workday job URLs (not company/job-specific) by detecting
 * fields semantically via label text, aria-label, data-automation-id,
 * data-uxi-widget-type, and nearby DOM context.
 *
 * Exposed operations:
 *   startApplication()     – click Apply, handle "Start Your Application" modal
 *   signInOrCreate()       – sign in with email or create account
 *   fillTextField()        – fill name, address, city, phone, etc.
 *   selectCountry()        – address country/territory
 *   selectPhoneCode()      – phone country-code virtualized list
 *   selectStateProvince()  – state/province standard dropdown
 *   selectDropdown()       – generic Workday multiselect/prompt
 *   searchPromptAndSelect()– school / company / degree search prompt
 *   selectRadioByMeaning() – authorization, sponsorship, previous employee
 *   selectSource()         – "How Did You Hear About Us?"
 *   uploadResume()         – file upload
 *   clickSaveAndContinue() – advance to next step
 *   getActiveLayer()       – return field intent → ref mapping
 */
import type { ExecuteToolFn, BlockerInfo, WorkdayFieldIntent } from "../types.js";
/**
 * Navigate the "Start Your Application" modal.
 * The modal appears after clicking Apply and contains:
 *   "Autofill with Resume" | "Apply Manually" | "Use My Last Application"
 *
 * The Workday-specific fix: navigate to /job/.../apply instead of
 * /details/.../apply so the modal contents appear in the DOM (not as a
 * React portal that is invisible to read_page).
 */
export declare function startApplication(executeTool: ExecuteToolFn, currentUrl: string, tabId?: number): Promise<{
    ok: boolean;
    blocker?: BlockerInfo;
}>;
export interface FillResult {
    ok: boolean;
    blocker?: BlockerInfo;
}
/**
 * Fill a plain text field (firstName, lastName, address, city, zip, phone, etc.)
 */
export declare function fillTextField(executeTool: ExecuteToolFn, ref: string, value: string, tabId?: number): Promise<FillResult>;
/**
 * Select the country calling code from the virtualized Workday phone-code list.
 * Uses the VirtualList scanner.
 *
 * @param target  e.g. "United States of America (+1)" or just "+1" or "United States"
 */
export declare function selectPhoneCode(executeTool: ExecuteToolFn, target: string, tabId?: number): Promise<FillResult>;
/**
 * Select an option from a Workday custom dropdown.
 * Uses keyboard-based real input events — no select_option / form_input.
 *
 * If the field requires a search query (school, company, degree), pass
 * searchText; if omitted it's derived from the target.
 */
export declare function selectWorkdayOption(executeTool: ExecuteToolFn, ref: string, target: string, searchText?: string, tabId?: number): Promise<FillResult>;
/**
 * For fields like School / Company / Field of Study that return no results
 * until you type a query and press Enter.
 *
 * Uses real keyboard/input events (no form_input / select_option).
 * Scopes the result listbox to the focused field via aria-controls /
 * data-uxi-multiselect-id or falls back to the most recently opened listbox.
 *
 * 1. Focus the field by ref
 * 2. Clear existing value via keyboard (Ctrl+A, Delete)
 * 3. Type searchText character-by-character via input events
 * 4. Press Enter
 * 5. Wait for a listbox scoped to this field
 * 6. Scan / rank / click best match
 */
export declare function searchPromptAndSelect(executeTool: ExecuteToolFn, ref: string, searchText: string, target: string, tabId?: number): Promise<FillResult>;
/**
 * Select a radio button by semantic meaning.
 * @param fieldLabel  Label of the question, e.g. "Are you legally authorized to work?"
 * @param answer      Semantic answer: "yes" | "no" | "true" | "false"
 */
export declare function selectRadioByMeaning(executeTool: ExecuteToolFn, fieldLabel: string, answer: string, tabId?: number): Promise<FillResult>;
export declare function selectSource(executeTool: ExecuteToolFn, ref: string, userValue: string, tabId?: number): Promise<FillResult>;
export declare function uploadFile(executeTool: ExecuteToolFn, filePath: string, tabId?: number): Promise<FillResult>;
export declare function clickSaveAndContinue(executeTool: ExecuteToolFn, ref?: string, tabId?: number): Promise<FillResult>;
/** Map a field label → WorkdayFieldIntent */
export declare function classifyFieldIntent(label: string): WorkdayFieldIntent;
