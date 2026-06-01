/**
 * Focused tests for the Webwright-inspired advanced-UI helpers.
 *
 * No test framework is wired into this repo, so this is a self-contained Node
 * script (run: `npm run test:advanced-ui`). It exercises the PURE helpers in
 * advanced-ui-core.js (importable without chrome) plus the reusable-recipes
 * catalog, using the pasted Workday fixtures in tests/fixtures/.
 *
 * Covers the acceptance points:
 *   - inspect_ui / detection identifies Workday country-phone-code as a
 *     multiselect/selectinput and school/field-of-study as workday_prompt.
 *   - select_option's scoring derives the right option ("Computer" → Computer Science).
 *   - virtualized scrolling cannot loop forever (shouldStopScroll guarantees).
 *   - failure output carries visibleOptions + nextRecommendation.
 *   - reusable recipes match the Workday domain.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  classifyWidgetType,
  isAdvancedWidgetType,
  scoreOptionMatch,
  matchThreshold,
  shouldStopScroll,
  MAX_VIRTUAL_SCROLLS,
  buildSelectFailure,
  summarizeWidget,
  ADVANCED_UI_PAGE_SOURCE,
} from './src/background/tool-handlers/advanced-ui-core.js';

import {
  getMatchingRecipes,
  renderRecipesForPrompt,
  BUILT_IN_RECIPES,
} from './src/background/modules/reusable-recipes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(__dirname, 'tests', 'fixtures');

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ok  - ${name}`); }
  else { fail++; console.error(`  FAIL- ${name}${detail ? ` :: ${detail}` : ''}`); }
}
function eq(name, actual, expected) {
  ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** Derive classification signals from a pasted HTML snippet (offline, regex). */
function extractSignals(html, id) {
  const tagRe = new RegExp(`<(input|select|textarea|button|div)\\b[^>]*\\bid=["']${id}["'][^>]*>`, 'i');
  const m = html.match(tagRe);
  const tagStr = m ? m[0] : '';
  const tag = m ? m[1].toLowerCase() : 'input';
  const attrs = {};
  for (const am of tagStr.matchAll(/([a-z0-9_-]+)\s*=\s*"([^"]*)"/gi)) attrs[am[1].toLowerCase()] = am[2];
  // Ancestor approximation: every data-automation-id / data-uxi-widget-type in the snippet.
  const ancestorAttrs = [];
  for (const am of html.matchAll(/data-automation-id\s*=\s*"([^"]*)"/gi)) ancestorAttrs.push({ 'data-automation-id': am[1] });
  for (const am of html.matchAll(/data-uxi-widget-type\s*=\s*"([^"]*)"/gi)) ancestorAttrs.push({ 'data-uxi-widget-type': am[1] });
  return {
    tag,
    type: attrs.type || '',
    role: attrs.role || '',
    attrs,
    ancestorAttrs,
    className: attrs.class || '',
    expanded: attrs['aria-expanded'] === 'true',
  };
}

function read(name) {
  return fs.readFileSync(path.join(FIX, name), 'utf8');
}

// ---------------------------------------------------------------------------
console.log('detectAdvancedWidget / classifyWidgetType (pasted Workday snippets):');
const phone = extractSignals(read('workday-country-phone-code.html'), 'phoneNumber--countryPhoneCode');
eq('country phone code → workday_multiselect', classifyWidgetType(phone), 'workday_multiselect');

const school = extractSignals(read('workday-school.html'), 'education-15--school');
eq('school → workday_prompt', classifyWidgetType(school), 'workday_prompt');

const fos = extractSignals(read('workday-field-of-study.html'), 'education-15--fieldOfStudy');
eq('field of study → workday_prompt', classifyWidgetType(fos), 'workday_prompt');

ok('phone/school/field-of-study are all advanced widgets',
  isAdvancedWidgetType(classifyWidgetType(phone)) &&
  isAdvancedWidgetType(classifyWidgetType(school)) &&
  isAdvancedWidgetType(classifyWidgetType(fos)));

// React Select + MUI + native select sanity
eq('react select control → react_select', classifyWidgetType({ tag: 'div', className: 'select__control', attrs: {}, ancestorAttrs: [] }), 'react_select');
eq('mui autocomplete → mui_autocomplete', classifyWidgetType({ tag: 'div', className: 'MuiAutocomplete-root', attrs: {}, ancestorAttrs: [] }), 'mui_autocomplete');
eq('aria combobox → combobox', classifyWidgetType({ tag: 'input', role: 'combobox', attrs: {}, ancestorAttrs: [] }), 'combobox');
eq('native select → native_select', classifyWidgetType({ tag: 'select', attrs: {}, ancestorAttrs: [] }), 'native_select');
eq('plain text input → text', classifyWidgetType({ tag: 'input', type: 'text', attrs: {}, ancestorAttrs: [] }), 'text');
eq('checkbox → checkbox', classifyWidgetType({ tag: 'input', type: 'checkbox', attrs: {}, ancestorAttrs: [] }), 'checkbox');
ok('native_select / text are NOT advanced', !isAdvancedWidgetType('native_select') && !isAdvancedWidgetType('text'));

// ---------------------------------------------------------------------------
console.log('scoreOptionMatch (derive/search the right option):');
const options = ['Biomedical Engineering', 'Business Administration', 'Chemical Engineering', 'Civil Engineering', 'Computer Science'];
const best = options
  .map((o) => ({ o, s: scoreOptionMatch('Computer', o, 'fuzzy') }))
  .sort((a, b) => b.s - a.s)[0];
eq('"Computer" best match → Computer Science', best.o, 'Computer Science');
eq('exact match scores 1', scoreOptionMatch('Computer Science', 'Computer Science', 'exact'), 1);
ok('exact mode rejects partial', scoreOptionMatch('Computer', 'Computer Science', 'exact') === 0);
ok('"Computer" beats unrelated option', scoreOptionMatch('Computer', 'Computer Science', 'fuzzy') > scoreOptionMatch('Computer', 'Business Administration', 'fuzzy'));
ok('match thresholds ordered', matchThreshold('exact') === 1 && matchThreshold('contains') === 0.5 && matchThreshold('fuzzy') === 0.34);

// ---------------------------------------------------------------------------
console.log('shouldStopScroll (virtualized list cannot loop forever):');
ok('stops when found', shouldStopScroll({ iteration: 1, found: true }).stop === true);
ok('stops at iteration cap', shouldStopScroll({ iteration: MAX_VIRTUAL_SCROLLS }).stop === true);
ok('stops at bottom', shouldStopScroll({ iteration: 3, atBottom: true }).stop === true);
const firstStale = shouldStopScroll({ iteration: 3, scrollTop: 100, lastScrollTop: 100, staleCount: 0 });
ok('1st no-progress does not stop but counts', firstStale.stop === false && firstStale.staleCount === 1);
ok('2nd no-progress stops', shouldStopScroll({ iteration: 4, scrollTop: 100, lastScrollTop: 100, staleCount: 1 }).stop === true);
const progress = shouldStopScroll({ iteration: 4, scrollTop: 200, lastScrollTop: 100, staleCount: 1 });
ok('progress resets stale and continues', progress.stop === false && progress.staleCount === 0);
// Simulated full loop must terminate.
(() => {
  let stale = 0, last = -1, top = 0, iters = 0;
  for (let i = 0; i < 1000; i++) {
    iters++;
    top = top; // no progress on purpose (worst case for looping)
    const d = shouldStopScroll({ iteration: i + 1, found: false, atBottom: false, scrollTop: top, lastScrollTop: last, staleCount: stale });
    stale = d.staleCount; last = top;
    if (d.stop) break;
  }
  ok('worst-case scroll loop terminates quickly', iters <= MAX_VIRTUAL_SCROLLS, `ran ${iters} iterations`);
})();

// ---------------------------------------------------------------------------
console.log('buildSelectFailure (useful failure output):');
const failObj = buildSelectFailure({
  reason: 'target_not_found',
  searched: 'Computer',
  visibleOptions: options,
  seenOptionsSample: options,
  virtualized: true,
  widgetType: 'workday_prompt',
});
ok('failure has ok=false', failObj.ok === false);
ok('failure includes visibleOptions', Array.isArray(failObj.visibleOptions) && failObj.visibleOptions.length > 0);
ok('failure includes nextRecommendation', typeof failObj.nextRecommendation === 'string' && failObj.nextRecommendation.length > 0);
ok('failure reports virtualized', failObj.virtualized === true);

// ---------------------------------------------------------------------------
console.log('summarizeWidget:');
const line = summarizeWidget({ widgetId: 'ui_5', type: 'workday_prompt', label: 'field of study', required: false, virtualized: true, optionCount: 161, visibleOptions: ['Computer Science'] });
ok('summary contains type', line.includes('workday_prompt'));
ok('summary contains label', line.includes('field of study'));
ok('summary marks virtualized', line.includes('virtualized'));

// ---------------------------------------------------------------------------
console.log('ADVANCED_UI_PAGE_SOURCE (self-contained page bundle):');
ok('bundle declares MAX_VIRTUAL_SCROLLS', ADVANCED_UI_PAGE_SOURCE.includes('const MAX_VIRTUAL_SCROLLS'));
ok('bundle includes __inspectUi', ADVANCED_UI_PAGE_SOURCE.includes('async function __inspectUi'));
ok('bundle includes __selectOption', ADVANCED_UI_PAGE_SOURCE.includes('async function __selectOption'));
ok('bundle includes classifyWidgetType', ADVANCED_UI_PAGE_SOURCE.includes('function classifyWidgetType'));

// ---------------------------------------------------------------------------
console.log('reusable-recipes catalog:');
ok('built-in workday recipe exists', BUILT_IN_RECIPES.some((r) => r.name === 'workday_select_prompt_option'));
ok('renderRecipesForPrompt lists the workday recipe', renderRecipesForPrompt(BUILT_IN_RECIPES).includes('workday_select_prompt_option'));
const recipes = await getMatchingRecipes({ host: 'acme.myworkdayjobs.com', query: 'field of study dropdown' });
ok('getMatchingRecipes returns matches for a Workday host', Array.isArray(recipes) && recipes.length > 0);
ok('Workday recipe ranks for myworkdayjobs.com', recipes.some((r) => r.name === 'workday_select_prompt_option'));

// ---------------------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
