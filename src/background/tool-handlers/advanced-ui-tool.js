/**
 * Advanced-UI tool handlers — inspect_ui, select_option, suggest_reusable_tools.
 *
 * These wrap the chrome/CDP plumbing around the pure + page-context helpers in
 * advanced-ui-core.js. Kept separate so advanced-ui-core.js stays importable in
 * Node unit tests (no chrome.* at import time).
 */

import { ensureDebugger, sendDebuggerCommand } from '../managers/debugger-manager.js';
import { createElementResolver } from '../dom-service/element-resolver.js';
import { ADVANCED_UI_PAGE_SOURCE, summarizeWidget } from './advanced-ui-core.js';
import {
  getMatchingRecipes,
  renderRecipesForPrompt,
  recordRecipeSuccess,
  recordRecipeFailure,
} from '../modules/reusable-recipes.js';
import { getLastFingerprintForTab } from './read-page-core.js';

const elementResolver = createElementResolver(sendDebuggerCommand);

/** Best-effort hostname for the active tab (for recipe domain keying). */
async function hostFor(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab?.url ? new URL(tab.url).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

/**
 * inspect_ui — return a compact structured description of interactive UI state.
 *
 * @param {Object} input
 * @param {number} input.tabId  (auto-injected by the dispatcher)
 * @param {number} [input.max]  max widgets to return
 * @returns {Promise<{output?: string, structured?: Object, error?: string}>}
 */
export async function handleInspectUi(input) {
  const tabId = input?.tabId;
  if (!tabId) return { error: 'inspect_ui: no active tab found.' };
  try {
    const attached = await ensureDebugger(tabId);
    if (!attached) return { error: 'inspect_ui: could not attach debugger to the tab.' };

    const opts = { max: Number(input?.max) || 50 };
    const expr = `(async () => { ${ADVANCED_UI_PAGE_SOURCE}\n return await __inspectUi(${JSON.stringify(opts)}); })()`;
    const res = await sendDebuggerCommand(tabId, 'Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
      allowUnsafeEvalBlockedByCSP: true,
    });
    if (res?.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluation error';
      return { error: `inspect_ui failed: ${msg}` };
    }
    const value = res?.result?.value;
    if (!value || !Array.isArray(value.widgets)) {
      return { error: 'inspect_ui: page returned no widgets (it may still be loading — retry).' };
    }

    const widgets = value.widgets;
    const lines = [`UI WIDGETS (${widgets.length} of ${value.counts?.total ?? widgets.length}; ${value.counts?.advanced ?? 0} advanced):`];
    for (const w of widgets) lines.push('  ' + summarizeWidget(w));
    lines.push('');
    lines.push('For custom/advanced dropdowns (workday_prompt, combobox, listbox, react_select, mui_autocomplete) use select_option({ widgetId, value }). For text/native_select/checkbox use form_input / computer as recommended above.');

    return {
      output: lines.join('\n'),
      structured: { widgets, counts: value.counts },
    };
  } catch (err) {
    return { error: `inspect_ui failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * select_option — deterministically select an option from an advanced dropdown.
 *
 * @param {Object} input
 * @param {number} input.tabId       (auto-injected by the dispatcher)
 * @param {string|number} [input.ref]      backendNodeId from read_page
 * @param {string} [input.widgetId]        id from inspect_ui (e.g. "ui_1")
 * @param {string} [input.fieldLabel]      label to locate the field by
 * @param {string} input.value             desired option text
 * @param {string} [input.searchText]      text to type before matching
 * @param {string} [input.matchMode]       exact | contains | fuzzy (default fuzzy)
 * @param {boolean} [input.allowPartial]   default true
 * @param {boolean} [input.verify]         default true
 * @param {number} [input.timeoutMs]       default 8000
 * @returns {Promise<{output?: string, structured?: Object, error?: string}>}
 */
export async function handleSelectOption(input) {
  const tabId = input?.tabId;
  if (!tabId) return { error: 'select_option: no active tab found.' };
  if (input?.value === undefined || input?.value === null || input?.value === '') {
    return { error: 'select_option: `value` (the desired option text) is required.' };
  }
  const opts = {
    value: input.value,
    widgetId: input.widgetId || null,
    fieldLabel: input.fieldLabel || null,
    searchText: input.searchText,
    matchMode: input.matchMode || 'fuzzy',
    allowPartial: input.allowPartial !== false,
    verify: input.verify !== false,
    timeoutMs: input.timeoutMs,
  };

  try {
    const attached = await ensureDebugger(tabId);
    if (!attached) return { error: 'select_option: could not attach debugger to the tab.' };

    let result;
    const backendNodeId = elementResolver.parseRef(input.ref);
    if (backendNodeId) {
      // Ref path: pass the resolved element straight into __selectOption.
      const fn = `async (el, opts) => { ${ADVANCED_UI_PAGE_SOURCE}\n return await __selectOption(el, opts); }`;
      result = await elementResolver.callFunction(tabId, backendNodeId, fn, [{ value: opts }]);
    } else {
      // Locator path: __selectOption resolves the field from widgetId/fieldLabel.
      if (!opts.widgetId && !opts.fieldLabel) {
        return { error: 'select_option: provide one of ref, widgetId, or fieldLabel to identify the field.' };
      }
      const expr = `(async () => { ${ADVANCED_UI_PAGE_SOURCE}\n var el = __locateField(${JSON.stringify(opts)}); return await __selectOption(el, ${JSON.stringify(opts)}); })()`;
      const res = await sendDebuggerCommand(tabId, 'Runtime.evaluate', {
        expression: expr,
        returnByValue: true,
        awaitPromise: true,
        allowUnsafeEvalBlockedByCSP: true,
      });
      if (res?.exceptionDetails) {
        const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluation error';
        return { error: `select_option failed: ${msg}` };
      }
      result = res?.result?.value;
    }

    if (!result) return { error: 'select_option: no result returned (page may have navigated).' };

    if (result.ok) {
      // Promote this proven flow into the reusable recipe catalog (best-effort).
      const host = await hostFor(tabId);
      recordRecipeSuccess({
        name: `select_option_${result.widgetType}`,
        description: `Select an option in a ${result.widgetType} widget by text.`,
        domain: host || '*',
        pattern: `${result.widgetType} dropdown ${input.fieldLabel || ''}`,
        parameters: { value: 'Desired option text', searchText: 'Optional keyword' },
        steps: [{ tool: 'select_option', input: { value: '{{value}}', searchText: '{{searchText}}' } }],
        verify: { type: 'field_value_contains', text: '{{value}}' },
      });
      return {
        output: `select_option OK (${result.widgetType}): selected "${result.selectedText}"${result.searched ? ` [searched: "${result.searched}"]` : ''}\n- ${(result.evidence || []).join('\n- ')}`,
        structured: result,
      };
    }
    // Record a failure so broken recipes for this widget/domain are deprioritized.
    recordRecipeFailure(`select_option_${result.widgetType}`, await hostFor(tabId));

    const vis = result.visibleOptions && result.visibleOptions.length ? `\nVisible options: ${result.visibleOptions.join(' | ')}` : '';
    const seen = result.seenOptionsSample && result.seenOptionsSample.length ? `\nSeen while scrolling: ${result.seenOptionsSample.slice(0, 15).join(' | ')}` : '';
    return {
      output: `select_option FAILED (${result.reason}; widget=${result.widgetType}; virtualized=${result.virtualized}). Searched: "${result.searched || opts.value}".${vis}${seen}\nNext: ${result.nextRecommendation}`,
      structured: result,
    };
  } catch (err) {
    return { error: `select_option failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * suggest_reusable_tools — return proven, parameterized workflow recipes that
 * match the current page/domain (Webwright-style crafted reusable tools).
 *
 * @param {Object} input
 * @param {number} input.tabId    (auto-injected by the dispatcher)
 * @param {string} [input.query]  free-text intent keywords
 * @returns {Promise<{output?: string, structured?: Object, error?: string}>}
 */
export async function handleSuggestReusableTools(input) {
  const tabId = input?.tabId;
  let host = '';
  let fingerprint = '';
  try {
    if (tabId) {
      host = await hostFor(tabId);
      const fp = getLastFingerprintForTab(tabId);
      if (fp?.fingerprint) fingerprint = fp.fingerprint;
    }
  } catch {
    /* host/fingerprint best-effort */
  }

  try {
    const recipes = await getMatchingRecipes({ host, fingerprint, query: input?.query, limit: 5 });
    if (!recipes.length) {
      return { output: 'No reusable recipes match this page yet. Proceed with inspect_ui + select_option; successful flows will be saved for next time.' };
    }
    return { output: renderRecipesForPrompt(recipes), structured: { recipes } };
  } catch (err) {
    return { error: `suggest_reusable_tools failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
