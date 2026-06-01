/**
 * Generic Adapter
 *
 * Fallback for non-Workday/Greenhouse/Lever sites. Uses Playwright-actionability-
 * style deterministic execution where possible, falling back to the existing
 * form_input / select_option / virtual-list helpers.
 *
 * The generic adapter intentionally does NOT know field semantics — it relies
 * on the active snapshot's FieldNode list and the orchestrator's profile-intent
 * mapping. It exposes the same primitive operations as the Workday adapter so
 * the orchestrator can treat all platforms uniformly.
 */
import type { ExecuteToolFn, BlockerInfo, FieldNode } from "../types.js";
export interface FillResult {
    ok: boolean;
    blocker?: BlockerInfo;
}
export declare function fillTextField(executeTool: ExecuteToolFn, ref: string, value: string, tabId?: number): Promise<FillResult>;
export declare function selectOption(executeTool: ExecuteToolFn, field: FieldNode, target: string, tabId?: number): Promise<FillResult>;
export declare function clickButton(executeTool: ExecuteToolFn, ref: string, tabId?: number): Promise<FillResult>;
export declare function uploadFile(executeTool: ExecuteToolFn, ref: string, filePath: string, tabId?: number): Promise<FillResult>;
