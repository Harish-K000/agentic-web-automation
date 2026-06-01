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
import { selectFromVirtualList } from "../execution/widgets/virtual-list.js";
import { rankCandidates } from "../util/fuzzy.js";
export async function fillTextField(executeTool, ref, value, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    const r = await executeTool("form_input", { ref, value, ...tabArgs });
    return {
        ok: !r.error,
        blocker: r.error
            ? { errorCode: "VALUE_NOT_COMMITTED", message: `Could not fill ref=${ref}: ${r.error}` }
            : undefined,
    };
}
export async function selectOption(executeTool, field, target, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    // Virtualized list → use scanner
    if (field.isVirtualized) {
        const r = await selectFromVirtualList(executeTool, null, target, tabId);
        return { ok: r.ok, blocker: r.blocker };
    }
    // Otherwise delegate to select_option which handles native + most custom
    const r = await executeTool("select_option", {
        ref: field.ref,
        value: target,
        matchMode: "fuzzy",
        allowPartial: true,
        verify: true,
        ...tabArgs,
    });
    if (!r.error) {
        const out = typeof r.output === "string" ? tryParse(r.output) : r.output;
        if (out?.ok === true || (!out && !r.error))
            return { ok: true };
        // select_option failed — surface visibleOptions as candidates if available
        if (out?.visibleOptions?.length) {
            const ranked = rankCandidates(target, out.visibleOptions);
            return {
                ok: false,
                blocker: {
                    errorCode: "AMBIGUOUS_MATCH",
                    message: `No confident match for "${target}".`,
                    field: field.label,
                    candidates: ranked.slice(0, 3).map((c) => ({ text: c.text, score: c.score })),
                },
            };
        }
    }
    return {
        ok: false,
        blocker: {
            errorCode: "VALUE_NOT_COMMITTED",
            message: `select_option failed for "${target}" on field "${field.label}".`,
        },
    };
}
export async function clickButton(executeTool, ref, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    const r = await executeTool("computer", { action: "left_click", ref, ...tabArgs });
    return { ok: !r.error };
}
export async function uploadFile(executeTool, ref, filePath, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    const r = await executeTool("file_upload", { ref, filePath, ...tabArgs });
    return { ok: !r.error };
}
function tryParse(s) {
    try {
        return JSON.parse(s);
    }
    catch {
        return null;
    }
}
