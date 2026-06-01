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

export {
  fillTextField,
  selectOption,
  clickButton,
  uploadFile,
  type FillResult,
} from "./generic.js";

/**
 * Greenhouse resume upload: the visible "Attach" button hides an
 * <input type=file>. Find the input directly.
 */
export async function attachResume(
  executeTool: ExecuteToolFn,
  filePath: string,
  tabId?: number
): Promise<{ ok: boolean; blocker?: BlockerInfo }> {
  const tabArgs = tabId !== undefined ? { tabId } : {};
  const find = await executeTool("javascript_tool", {
    action: "javascript_exec",
    text: `(() => {
      const input = document.querySelector('input[type="file"][id*="resume" i], input[type="file"]');
      return { found: !!input, ref: input ? input.__hanziLocalRef : null };
    })()`,
    ...tabArgs,
  });

  if (!find.output?.found) {
    return {
      ok: false,
      blocker: { errorCode: "USER_INPUT_REQUIRED", message: "No resume file input found." },
    };
  }

  const r = await executeTool("file_upload", {
    ref: find.output.ref,
    filePath,
    ...tabArgs,
  });
  return { ok: !r.error };
}
