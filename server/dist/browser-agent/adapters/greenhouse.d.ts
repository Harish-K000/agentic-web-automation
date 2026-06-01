/**
 * Greenhouse Adapter
 *
 * Greenhouse application forms are mostly standard HTML: text inputs, native
 * <select>, React Select (.select__control), and a file input for the resume.
 * They rarely use virtualized portaled lists, so the generic adapter handles
 * them well. This module exists as a place to add Greenhouse-specific quirks
 * (e.g. EEOC dropdowns, the "Attach" resume button) without polluting generic.
 *
 * For now it re-exports the generic primitives and adds a couple of
 * Greenhouse-aware helpers.
 */
import type { ExecuteToolFn, BlockerInfo } from "../types.js";
export { fillTextField, selectOption, clickButton, uploadFile, type FillResult, } from "./generic.js";
/**
 * Greenhouse resume upload: the visible "Attach" button hides an
 * <input type=file>. Find the input directly.
 */
export declare function attachResume(executeTool: ExecuteToolFn, filePath: string, tabId?: number): Promise<{
    ok: boolean;
    blocker?: BlockerInfo;
}>;
