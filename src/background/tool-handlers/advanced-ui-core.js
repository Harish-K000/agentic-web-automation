/**
 * Advanced UI core — Webwright-inspired deterministic handling of complex
 * dynamic dropdowns (Workday prompts/multiselect, ARIA combobox/listbox,
 * React Select, MUI Autocomplete, generic portal + virtualized option lists).
 *
 * Why this exists
 * ---------------
 * `form_input` already handles most dropdowns, but the LLM still gets stuck on
 * the hard cases: virtualized lists, portaled menus, options that only render
 * after typing, and selections that commit only on a real option click. When
 * that happens the model falls back to read_page/screenshot/click loops that
 * burn 20-30 turns. Following Microsoft Webwright's finding — small models do
 * better selecting from crafted reusable tools than rediscovering UI behavior
 * one click at a time — the inspect_ui / select_option tools (in
 * advanced-ui-tool.js) build on the helpers in this file.
 *
 * Design constraints (kept identical to the rest of the extension):
 *   - Detection prefers roles, aria-*, data-automation-id, data-uxi-* and
 *     visible text + DOM relationships over fragile CSS class names.
 *   - The DOM helpers are authored as real functions and shipped into the page
 *     via Function.prototype.toString(), so there is a SINGLE source of truth
 *     that is also unit-testable in Node (the pure helpers, at least).
 *   - The page bundle is self-contained: every function it references is
 *     concatenated in, so no module-scope closure leaks into the page.
 *
 * This module is INTENTIONALLY free of chrome.* / CDP imports so the pure
 * helpers (and the page-source string) are importable in Node unit tests. The
 * tool handlers that need chrome/CDP live in advanced-ui-tool.js.
 */

// ===========================================================================
// PURE HELPERS — importable in Node for unit tests AND shipped into the page.
// They must be self-contained (no imports, no module-scope references) because
// they are stringified via toString() and re-declared inside the page bundle.
// ===========================================================================

/** Collapse whitespace, trim, lowercase. */
export function normalizeText(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Tokenize for fuzzy matching: drop punctuation, stopwords, naive singularize. */
export function tokenizeForMatch(s) {
  const STOP = new Set(['and', 'or', 'of', 'the', 'a', 'an', 'select', 'one', 'required', 'general', 'please', 'choose']);
  return normalizeText(s)
    .replace(/[()]/g, ' ')
    .replace(/[^a-z0-9+]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t))
    .map((t) => (t.endsWith('s') && t.length > 3 ? t.slice(0, -1) : t));
}

/**
 * Score how well `option` matches `query` in [0,1].
 *   mode='exact'    → 1 only on normalized equality, else 0.
 *   mode='contains' → 1 on equality; ~0.7-0.95 on substring either direction; else 0.
 *   mode='fuzzy'    → equality/substring as above, otherwise token-overlap score.
 */
export function scoreOptionMatch(query, option, mode = 'fuzzy') {
  const q = normalizeText(query);
  const o = normalizeText(option);
  if (!q || !o) return 0;
  if (q === o) return 1;
  if (mode === 'exact') return 0;

  if (o.includes(q) || q.includes(o)) {
    const ratio = Math.min(q.length, o.length) / Math.max(q.length, o.length);
    return 0.7 + 0.25 * ratio;
  }
  if (mode === 'contains') return 0;

  const qt = tokenizeForMatch(query);
  const ot = tokenizeForMatch(option);
  if (!qt.length || !ot.length) return 0;
  let overlap = 0;
  for (const t of qt) {
    if (ot.some((x) => x === t || x.includes(t) || t.includes(x))) overlap++;
  }
  const overlapScore = overlap / Math.max(qt.length, 1);
  const optionPenalty = Math.min(ot.length / Math.max(qt.length, 1), 5);
  return Math.min(0.69, (overlapScore / Math.sqrt(optionPenalty)) * 0.69);
}

/** Default acceptance threshold per match mode. */
export function matchThreshold(mode = 'fuzzy') {
  if (mode === 'exact') return 1;
  if (mode === 'contains') return 0.5;
  return 0.34;
}

/** Hard cap on virtualized-list scroll iterations (anti-infinite-loop). */
export const MAX_VIRTUAL_SCROLLS = 25;

/**
 * Decide whether to stop scrolling a virtualized list. Pure so the
 * anti-infinite-loop guarantee is unit-testable. Stops when: the target was
 * found, the iteration cap is hit, the bottom is reached, or scrollTop has not
 * advanced for two consecutive attempts.
 *
 * @returns {{ stop: boolean, staleCount: number, reason: string }}
 */
export function shouldStopScroll(state) {
  const {
    iteration, maxScrolls = MAX_VIRTUAL_SCROLLS, found = false,
    atBottom = false, scrollTop, lastScrollTop, staleCount = 0,
  } = state || {};
  if (found) return { stop: true, staleCount, reason: 'found' };
  if (iteration >= maxScrolls) return { stop: true, staleCount, reason: 'max' };
  if (atBottom) return { stop: true, staleCount, reason: 'bottom' };
  if (scrollTop === lastScrollTop) {
    const sc = staleCount + 1;
    return { stop: sc >= 2, staleCount: sc, reason: sc >= 2 ? 'stale' : 'progress' };
  }
  return { stop: false, staleCount: 0, reason: 'progress' };
}

/**
 * Classify a widget from pre-extracted DOM signals. Pure so it can be unit
 * tested against the structure of pasted Workday/React/MUI snippets without a
 * live DOM. `signals` is produced by auiBuildSignals(el) in the page.
 *
 * @param {Object} signals
 * @param {string} signals.tag             lowercased tag name
 * @param {string} signals.type            input type
 * @param {string} signals.role            role attr or AX role
 * @param {Object} signals.attrs           own attributes (lowercased keys)
 * @param {Array<Object>} signals.ancestorAttrs  ancestor attribute maps (closest-first)
 * @param {string} signals.className       own className string
 * @param {boolean} signals.expanded       aria-expanded === 'true'
 * @returns {string} widget type
 */
export function classifyWidgetType(signals) {
  const s = signals || {};
  const attrs = s.attrs || {};
  const ancestors = Array.isArray(s.ancestorAttrs) ? s.ancestorAttrs : [];
  const tag = s.tag || '';
  const role = (s.role || '').toLowerCase();
  const cls = (s.className || '').toString();
  const uxi = (attrs['data-uxi-widget-type'] || '').toLowerCase();
  const aid = (attrs['data-automation-id'] || '').toLowerCase();
  const uxiEl = (attrs['data-uxi-element-id'] || '').toLowerCase();
  const has = (pred) => attrs && pred(attrs);
  const ancHas = (pred) => ancestors.some((a) => a && pred(a));

  const anyUxi = (key, val) =>
    (attrs[key] || '').toLowerCase() === val || ancHas((a) => (a[key] || '').toLowerCase() === val);
  const anyAid = (re) =>
    re.test(aid) || ancHas((a) => re.test((a['data-automation-id'] || '').toLowerCase()));

  // --- Workday -----------------------------------------------------------
  if (anyUxi('data-uxi-widget-type', 'multiselect') || anyAid(/multiselect|multiselectcontainer/)) {
    return 'workday_multiselect';
  }
  if (
    uxi === 'selectinput' ||
    uxiEl.startsWith('selectinput') ||
    aid === 'searchbox' ||
    /^promptoption/.test(uxiEl) ||
    anyAid(/promptoption|activelistcontainer|selectinput|promptsearchbutton/)
  ) {
    return 'workday_prompt';
  }

  // --- MUI Autocomplete --------------------------------------------------
  if (/mui-?autocomplete/i.test(cls) || ancestors.some((a) => /mui-?autocomplete/i.test((a.class || a.className || '')))) {
    return 'mui_autocomplete';
  }

  // --- React Select ------------------------------------------------------
  if (/(^|[\s_-])select__(control|input|value-container|menu|listbox|container)/.test(cls) ||
      ancestors.some((a) => /(^|[\s_-])select__(control|menu|container)/.test((a.class || a.className || '')))) {
    return 'react_select';
  }

  // --- Generic ARIA combobox / listbox ----------------------------------
  if (role === 'combobox' || has((a) => a['aria-autocomplete'] === 'list')) return 'combobox';
  if (role === 'listbox') return 'listbox';
  if (has((a) => a['aria-haspopup'] === 'listbox' || a['aria-haspopup'] === 'true')) return 'combobox';

  // --- Native form controls ---------------------------------------------
  if (tag === 'select') return 'native_select';
  if (tag === 'textarea') return 'textarea';
  if (role === 'textbox' && s.type === 'textarea') return 'textarea';
  if (role === 'checkbox' || (tag === 'input' && s.type === 'checkbox')) return 'checkbox';
  if (role === 'radio' || (tag === 'input' && s.type === 'radio')) return 'radio';
  if (role === 'dialog' || role === 'alertdialog') return 'modal';
  if (
    (tag === 'input' && ['date', 'datetime-local', 'month', 'week', 'time'].includes(s.type)) ||
    /datepicker|date-?picker|calendar/.test(aid) ||
    /\b(mm[/\-.]dd[/\-.]yyyy|dd[/\-.]mm[/\-.]yyyy)\b/.test((attrs.placeholder || '').toLowerCase())
  ) {
    return 'datepicker';
  }
  if (tag === 'button' || role === 'button' || (tag === 'input' && ['submit', 'button', 'reset'].includes(s.type))) {
    return 'button';
  }
  if (tag === 'input') return 'text';
  return 'unknown';
}

const ADVANCED_TYPES = new Set([
  'workday_prompt', 'workday_multiselect', 'combobox', 'listbox',
  'react_select', 'mui_autocomplete', 'datepicker',
]);

/** Is this a widget select_option should handle (vs. plain text/checkbox)? */
export function isAdvancedWidgetType(type) {
  return ADVANCED_TYPES.has(type);
}

/** Compact one-line human-readable summary of a widget descriptor. */
export function summarizeWidget(w) {
  if (!w) return '';
  const bits = [`[${w.widgetId || w.ref || '?'}] ${w.type}`];
  if (w.label) bits.push(`"${w.label}"`);
  if (w.required) bits.push('required');
  if (w.disabled) bits.push('disabled');
  if (w.expanded === true) bits.push('expanded');
  if (w.selected && w.selected.length) bits.push(`selected=${JSON.stringify(w.selected)}`);
  else if (w.value) bits.push(`value="${w.value}"`);
  if (w.virtualized === true) bits.push('virtualized');
  if (typeof w.optionCount === 'number') bits.push(`options=${w.optionCount}`);
  if (w.visibleOptions && w.visibleOptions.length) {
    bits.push(`visible=[${w.visibleOptions.slice(0, 4).join(', ')}${w.visibleOptions.length > 4 ? ', …' : ''}]`);
  }
  return bits.join(' ');
}

/** Build a useful failure object for select_option. Pure / testable. */
export function buildSelectFailure({ reason, searched, visibleOptions = [], seenOptionsSample = [], virtualized = false, widgetType = 'unknown', extra }) {
  const next =
    reason === 'target_not_found'
      ? 'Try a different searchText (a shorter, distinctive keyword). The runtime will replan from the active overlay state with the closest available option.'
      : reason === 'field_not_found'
        ? 'The runtime needs a fresh active snapshot — the field ref may be stale. Retry after the snapshot refreshes.'
        : reason === 'not_committed'
          ? 'The option was clicked but the field did not commit it. The runtime will reopen the overlay and replan from the active overlay state.'
          : 'The runtime will take a fresh snapshot and retry with the active overlay state.';
  return {
    ok: false,
    reason,
    widgetType,
    searched,
    visibleOptions: visibleOptions.slice(0, 15),
    seenOptionsSample: seenOptionsSample.slice(0, 25),
    virtualized,
    nextRecommendation: next,
    ...(extra || {}),
  };
}

// ===========================================================================
// PAGE-CONTEXT DOM HELPERS — authored as real functions, shipped via toString.
// They run in the page and may freely use document / window / DOM APIs.
// They are NOT meant to be called in Node (no DOM), only stringified.
// ===========================================================================

/* eslint-disable no-unused-vars */

function auiVisible(el) {
  if (!el || !el.getBoundingClientRect) return false;
  if (el.offsetParent !== null) return true;
  try {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  } catch (_e) {
    return false;
  }
}

function auiFieldLabel(el) {
  const parts = [];
  const add = (v) => { v = String(v == null ? '' : v).trim(); if (v) parts.push(v); };
  if (el.getAttribute) {
    add(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name'));
  }
  if (el.id && window.CSS && CSS.escape) {
    const lab = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
    if (lab) add(lab.textContent);
  }
  let n = el;
  for (let i = 0; i < 7 && n; i++, n = n.parentElement) {
    if (n.querySelector) {
      const l = n.querySelector('[data-automation-id="formFieldLabel"], [data-automation-id="promptOption"], label, legend');
      if (l) add(l.textContent);
    }
    const labelledBy = n.getAttribute && n.getAttribute('aria-labelledby');
    if (labelledBy && window.CSS && CSS.escape) {
      add(labelledBy.split(/\s+/).map((id) => (document.getElementById(id)?.textContent || '')).join(' '));
    }
    if (parts.length) break;
  }
  return normalizeText(parts.join(' ')).slice(0, 120);
}

function auiBuildSignals(el) {
  const attrs = {};
  if (el.attributes) {
    for (const a of el.attributes) attrs[a.name.toLowerCase()] = a.value;
  }
  const ancestorAttrs = [];
  let n = el.parentElement;
  for (let i = 0; i < 6 && n; i++, n = n.parentElement) {
    const m = {};
    if (n.attributes) for (const a of n.attributes) m[a.name.toLowerCase()] = a.value;
    m.class = (n.className && n.className.toString) ? n.className.toString() : '';
    ancestorAttrs.push(m);
  }
  return {
    tag: (el.tagName || '').toLowerCase(),
    type: (el.getAttribute && el.getAttribute('type')) || (el.tagName === 'TEXTAREA' ? 'textarea' : ''),
    role: (el.getAttribute && el.getAttribute('role')) || '',
    attrs,
    ancestorAttrs,
    className: (el.className && el.className.toString) ? el.className.toString() : '',
    expanded: el.getAttribute && el.getAttribute('aria-expanded') === 'true',
  };
}

function detectAdvancedWidget(el) {
  if (!el || !el.getAttribute) return 'unknown';
  return classifyWidgetType(auiBuildSignals(el));
}

/** Find the search/typeable input associated with a field element. */
function auiFindSearchInput(el) {
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return el;
  const combo = el.closest && el.closest('[role="combobox"]');
  if (combo) {
    const inp = combo.querySelector('input, textarea');
    if (inp) return inp;
  }
  if (el.querySelector) {
    const inp = el.querySelector('input[role="combobox"], input[aria-autocomplete="list"], input[data-automation-id="searchBox"], input, textarea');
    if (inp) return inp;
  }
  return null;
}

/** Find an OPEN listbox/option popup anywhere on the page, including portals. */
function findOpenListbox() {
  const sels = [
    '[data-automation-id="activeListContainer"]',
    '[role="listbox"]',
    '.MuiAutocomplete-popper [role="listbox"]',
    '.select__menu',
    '.select__menu-list',
  ];
  const found = [];
  for (const sel of sels) {
    for (const node of document.querySelectorAll(sel)) {
      if (auiVisible(node)) found.push(node);
    }
  }
  return found;
}

/** A portal is an open listbox that is NOT a descendant of the field. */
function findDropdownPortal(el) {
  const lists = findOpenListbox();
  for (const list of lists) {
    if (!el || !list.contains(el)) {
      return list;
    }
  }
  return lists[0] || null;
}

/** Collect currently-rendered, visible option elements (shadow-DOM aware). */
function collectVisibleOptions(root) {
  const out = [];
  const seen = new Set();
  const scope = root || document;
  const walk = (r) => {
    if (!r || !r.querySelectorAll) return;
    const opts = r.querySelectorAll('[role="option"]:not([aria-disabled="true"]), [data-automation-id="promptOption"], li[role="option"], .select__option');
    for (const o of opts) {
      if (seen.has(o)) continue;
      if (auiVisible(o) || o.offsetHeight > 0) { seen.add(o); out.push(o); }
    }
    if (r.createTreeWalker) {
      const w = r.createTreeWalker(r, NodeFilter.SHOW_ELEMENT);
      let node = w.nextNode();
      while (node) { if (node.shadowRoot) walk(node.shadowRoot); node = w.nextNode(); }
    }
  };
  walk(scope);
  return out;
}

/** Find the scrollable container that holds the option list (for virtualized lists). */
function findScrollableOptionContainer(listbox) {
  const candidates = [];
  if (listbox) candidates.push(listbox);
  let n = listbox;
  for (let i = 0; i < 5 && n; i++, n = n.parentElement) candidates.push(n);
  const firstOpt = listbox && listbox.querySelector('[role="option"], [data-automation-id="promptOption"], .select__option');
  if (firstOpt) {
    let p = firstOpt.parentElement;
    for (let i = 0; i < 6 && p; i++, p = p.parentElement) candidates.push(p);
  }
  for (const c of candidates) {
    if (!c) continue;
    try {
      const cs = getComputedStyle(c);
      const scrollable = /(auto|scroll)/.test(cs.overflowY) || /(auto|scroll)/.test(cs.overflow);
      if (scrollable && c.scrollHeight > c.clientHeight + 4) return c;
    } catch (_e) { /* ignore */ }
  }
  return listbox || null;
}

/** Detect virtualization: aria-setsize/option-count far exceeds rendered rows. */
function auiVirtualizationInfo(listbox, visibleCount) {
  let optionCount = null;
  let virtualized = 'unknown';
  if (listbox) {
    const anyOpt = listbox.querySelector('[role="option"][aria-setsize], [aria-setsize]');
    const setsize = anyOpt && parseInt(anyOpt.getAttribute('aria-setsize'), 10);
    if (setsize && setsize > 0) {
      optionCount = setsize;
      virtualized = setsize > visibleCount + 2;
    }
  }
  return { optionCount, virtualized };
}

/** Click an option the way a real user would so React/MUI/Workday all commit. */
async function clickOptionLikeUser(opt) {
  if (!opt) return false;
  if (opt.scrollIntoView) opt.scrollIntoView({ block: 'nearest' });
  await new Promise((r) => setTimeout(r, 60));
  const rect = opt.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const init = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
  try { opt.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' })); } catch (_e) {}
  opt.dispatchEvent(new MouseEvent('mousedown', init));
  try { opt.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerType: 'mouse' })); } catch (_e) {}
  opt.dispatchEvent(new MouseEvent('mouseup', init));
  opt.click();
  await new Promise((r) => setTimeout(r, 300));
  return true;
}

/** Type into a controlled input so React sees the value change. */
function auiTypeInto(inp, text) {
  if (!inp) return;
  const proto = inp.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  inp.focus();
  if (setter) { setter.call(inp, ''); inp.dispatchEvent(new Event('input', { bubbles: true })); setter.call(inp, text); }
  else { inp.value = text; }
  inp.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Verify a value was committed using several evidence channels. */
function verifyOptionCommitted(el, value, fieldLabel) {
  const want = normalizeText(value);
  if (!want) return { committed: false, evidence: '' };
  const scopes = [];
  let n = el;
  for (let i = 0; i < 6 && n; i++, n = n.parentElement) scopes.push(n);
  const combo = el.closest && el.closest('[role="combobox"], [data-uxi-widget-type], .MuiAutocomplete-root, .select__control');
  if (combo) scopes.push(combo);

  // 1. input value
  const inp = auiFindSearchInput(el);
  if (inp && normalizeText(inp.value).includes(want)) {
    return { committed: true, evidence: 'input value = "' + inp.value + '"' };
  }
  // 2. selected chips / single value / prompt selection label / aria-selected
  for (const sc of scopes) {
    if (!sc || !sc.querySelectorAll) continue;
    const chips = sc.querySelectorAll(
      '[data-automation-id="selectedItem"], [data-automation-id="promptSelectionLabel"], .select__single-value, .select__multi-value__label, .MuiChip-label, [aria-selected="true"]'
    );
    for (const chip of chips) {
      const t = normalizeText((chip.getAttribute && (chip.getAttribute('data-automation-label') || chip.getAttribute('title'))) || chip.textContent);
      if (t && (t.includes(want) || want.includes(t))) {
        return { committed: true, evidence: 'selected value = "' + (chip.textContent || '').trim() + '"' };
      }
    }
  }
  // 3. field container text (fallback)
  for (const sc of scopes) {
    const t = normalizeText(sc && sc.textContent);
    if (t && t.includes(want)) return { committed: true, evidence: 'field container shows "' + value + '"' };
  }
  return { committed: false, evidence: '' };
}

/** Locate a field element from select_option opts when no resolved element. */
function __locateField(opts) {
  const o = opts || {};
  if (o.widgetId) {
    const byStamp = document.querySelector('[data-hanzi-ui-id="' + o.widgetId + '"]');
    if (byStamp) return byStamp;
  }
  if (o.fieldLabel) {
    const want = normalizeText(o.fieldLabel);
    const cands = document.querySelectorAll('input, textarea, select, [role="combobox"], [data-uxi-widget-type], button[aria-haspopup]');
    let best = null;
    let bestScore = 0;
    for (const c of cands) {
      if (!auiVisible(c)) continue;
      const lbl = auiFieldLabel(c);
      if (!lbl) continue;
      const sc = lbl === want ? 1 : (lbl.includes(want) || want.includes(lbl) ? 0.7 : 0);
      if (sc > bestScore) { best = c; bestScore = sc; }
    }
    if (best) return best;
  }
  return null;
}

/** Summarize one widget element into a descriptor object for inspect_ui. */
function __summarizeWidgetEl(el, id) {
  const type = detectAdvancedWidget(el);
  const label = auiFieldLabel(el);
  const attrs = {};
  if (el.attributes) for (const a of el.attributes) attrs[a.name.toLowerCase()] = a.value;
  const expanded = attrs['aria-expanded'] === 'true' ? true : (attrs['aria-expanded'] === 'false' ? false : undefined);
  const required = attrs.required != null || attrs['aria-required'] === 'true' || /\brequired\b/.test(label);
  const disabled = attrs.disabled != null || attrs['aria-disabled'] === 'true';
  const inp = auiFindSearchInput(el);
  const value = (inp && inp.value) || attrs.value || '';

  const selected = [];
  const scope = (el.closest && (el.closest('[role="combobox"], [data-uxi-widget-type], .MuiAutocomplete-root, .select__control') || el.parentElement)) || el;
  if (scope && scope.querySelectorAll) {
    for (const chip of scope.querySelectorAll('[data-automation-id="selectedItem"], .select__single-value, .select__multi-value__label, .MuiChip-label')) {
      const t = ((chip.getAttribute && (chip.getAttribute('data-automation-label') || chip.getAttribute('title'))) || chip.textContent || '').trim();
      if (t) selected.push(t);
    }
  }

  const descriptor = {
    widgetId: id,
    type,
    label,
    required,
    disabled,
    value: value || '',
    selected,
  };
  if (expanded !== undefined) descriptor.expanded = expanded;

  if (['combobox', 'listbox', 'workday_prompt', 'workday_multiselect', 'react_select', 'mui_autocomplete'].includes(type)) {
    const listbox = findDropdownPortal(el);
    if (listbox && (expanded === true || auiVisible(listbox))) {
      const opts = collectVisibleOptions(listbox);
      descriptor.visibleOptions = opts.slice(0, 8).map((o) => (o.textContent || '').trim()).filter(Boolean);
      const vinfo = auiVirtualizationInfo(listbox, opts.length);
      descriptor.virtualized = vinfo.virtualized;
      if (vinfo.optionCount != null) descriptor.optionCount = vinfo.optionCount;
      descriptor.portalEvidence = !el.contains(listbox);
    } else {
      descriptor.virtualized = 'unknown';
    }
    descriptor.recommendedAction = { tool: 'select_option', input: { widgetId: id, value: '<desired option>' } };
  } else if (type === 'native_select') {
    descriptor.recommendedAction = { tool: 'form_input', input: { ref: '<ref>', value: '<option text>' } };
  } else if (type === 'datepicker') {
    descriptor.recommendedAction = { tool: 'form_input', input: { ref: '<ref>', value: 'MM/DD/YYYY' } };
  } else if (type === 'checkbox' || type === 'radio') {
    descriptor.recommendedAction = { tool: 'computer', input: { action: 'left_click', ref: '<ref>' } };
  } else if (type === 'text' || type === 'textarea') {
    descriptor.recommendedAction = { tool: 'form_input', input: { ref: '<ref>', value: '<text>' } };
  }
  return descriptor;
}

/** Entry point: scan the page and return interactive widget descriptors. */
async function __inspectUi(opts) {
  const o = opts || {};
  const max = o.max || 50;
  const candidateSel = [
    'input', 'textarea', 'select', 'button',
    '[role="combobox"]', '[role="listbox"]', '[role="checkbox"]', '[role="radio"]',
    '[role="dialog"]', '[role="alertdialog"]', '[aria-haspopup]',
    '.MuiAutocomplete-root', '.select__control',
    '[data-uxi-widget-type]', '[data-automation-id="selectinput"]',
    '[data-automation-id="multiSelectContainer"]', '[data-automation-id="searchBox"]',
  ].join(',');

  const seen = new Set();
  const cands = [];
  for (const el of document.querySelectorAll(candidateSel)) {
    if (seen.has(el)) continue;
    if (el.type === 'hidden') continue;
    if (!auiVisible(el) && el.type !== 'file') continue;
    seen.add(el);
    cands.push(el);
  }

  let counter = 0;
  const advanced = [];
  const basic = [];
  for (const el of cands) {
    const id = 'ui_' + (++counter);
    if (el.setAttribute) el.setAttribute('data-hanzi-ui-id', id);
    const d = __summarizeWidgetEl(el, id);
    if (['workday_prompt', 'workday_multiselect', 'combobox', 'listbox', 'react_select', 'mui_autocomplete', 'datepicker', 'modal'].includes(d.type)) {
      advanced.push(d);
    } else {
      basic.push(d);
    }
  }
  const widgets = advanced.concat(basic).slice(0, max);
  return { widgets, counts: { total: cands.length, advanced: advanced.length, basic: basic.length } };
}

/** Entry point: deterministically select an option in an advanced dropdown. */
async function __selectOption(el, opts) {
  const o = opts || {};
  if (!el) el = __locateField(o);
  if (!el) {
    return { ok: false, reason: 'field_not_found', searched: o.value || '', visibleOptions: [], seenOptionsSample: [], virtualized: false, widgetType: 'unknown',
      nextRecommendation: 'The runtime needs a fresh active snapshot — the field ref may be stale. Retry after the snapshot refreshes.' };
  }
  const evidence = [];
  const widgetType = detectAdvancedWidget(el);
  const value = String(o.value == null ? '' : o.value);
  const mode = o.matchMode || 'fuzzy';
  const allowPartial = o.allowPartial !== false;
  const verify = o.verify !== false;
  const timeoutMs = Math.min(Math.max(Number(o.timeoutMs) || 8000, 1500), 20000);
  const fieldLabel = auiFieldLabel(el);

  // Native select short-circuit — deterministic, no listbox needed.
  if (el instanceof HTMLSelectElement) {
    const options = Array.from(el.options);
    let best = null, bestScore = 0;
    for (const opt of options) {
      const sc = Math.max(scoreOptionMatch(value, opt.text, mode), scoreOptionMatch(value, opt.value, 'exact'));
      if (sc > bestScore) { best = opt; bestScore = sc; }
    }
    if (best && bestScore >= matchThreshold(mode)) {
      el.value = best.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, widgetType: 'native_select', searched: value, selectedText: best.text, finalValue: best.value,
        evidence: ['Native <select> matched option "' + best.text + '"'] };
    }
    return { ok: false, reason: 'target_not_found', widgetType: 'native_select', searched: value, virtualized: false,
      visibleOptions: options.slice(0, 15).map((x) => x.text), seenOptionsSample: options.map((x) => x.text).slice(0, 25),
      nextRecommendation: 'Use form_input with the EXACT option text from visibleOptions for native selects.' };
  }

  // 1-3. Resolve/click/focus the field like a user.
  if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
  const trigger = (el.closest && el.closest('.select__control')) || el;
  try { trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); } catch (_e) {}
  trigger.click();
  evidence.push('Opened ' + widgetType + (fieldLabel ? ' "' + fieldLabel + '"' : ''));
  await new Promise((r) => setTimeout(r, 250));

  // 4-5. Type search text (explicit or derived from value).
  const inp = auiFindSearchInput(el);
  let searchText = o.searchText != null ? String(o.searchText) : '';
  if (!searchText && value) {
    const words = value.split(/[\s,()]+/).filter(Boolean);
    searchText = words.slice(0, 2).join(' ') || value;
  }
  if (inp && searchText) {
    inp.focus();
    inp.click();
    auiTypeInto(inp, searchText);
    evidence.push('Typed search text: ' + searchText);
  }

  // 6. Wait for the listbox / options to render.
  const deadline = Date.now() + timeoutMs;
  let listbox = null;
  let options = [];
  const seenTexts = new Set();
  const recordSeen = (els) => els.forEach((x) => { const t = (x.textContent || '').trim(); if (t) seenTexts.add(t); });
  while (Date.now() < deadline) {
    listbox = findDropdownPortal(el);
    options = collectVisibleOptions(listbox || document);
    recordSeen(options);
    if (options.length > 0) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  // Keyboard fallback if NOTHING ever rendered (some widgets only commit via Enter).
  if (options.length === 0 && inp) {
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    await new Promise((r) => setTimeout(r, 250));
    const v = verify ? verifyOptionCommitted(el, value, fieldLabel) : { committed: true, evidence: 'keyboard commit (unverified)' };
    if (v.committed) {
      evidence.push('Committed via keyboard (no listbox rendered)');
      return { ok: true, widgetType, searched: searchText, selectedText: value, finalValue: value, evidence };
    }
    return { ok: false, reason: 'target_not_found', widgetType, searched: searchText, virtualized: false,
      visibleOptions: [], seenOptionsSample: Array.from(seenTexts).slice(0, 25),
      nextRecommendation: 'No option list rendered. The runtime will retry with a fresh snapshot or a different search approach.' };
  }

  // 7-8. Match within visible; otherwise scroll a virtualized list collecting options.
  const pickBest = (els) => {
    let b = null, bs = 0;
    for (const op of els) {
      const sc = scoreOptionMatch(value, op.textContent || '', mode);
      if (sc > bs) { b = op; bs = sc; }
    }
    return { best: b, bestScore: bs };
  };

  let { best, bestScore } = pickBest(options);
  const threshold = matchThreshold(mode);
  const scrollContainer = findScrollableOptionContainer(listbox);
  const vinfo = auiVirtualizationInfo(listbox, options.length);
  let virtualized = vinfo.virtualized === true;

  if ((!best || bestScore < threshold) && scrollContainer) {
    // 9. Virtualized scroll loop with hard caps + no-progress detection.
    let lastScrollTop = -1;
    let stale = 0;
    for (let i = 0; i < MAX_VIRTUAL_SCROLLS && Date.now() < deadline; i++) {
      scrollContainer.scrollTop = Math.min(scrollContainer.scrollTop + Math.max(scrollContainer.clientHeight - 20, 120), scrollContainer.scrollHeight);
      await new Promise((r) => setTimeout(r, 120));
      const cur = collectVisibleOptions(listbox || document);
      recordSeen(cur);
      virtualized = true;
      const res = pickBest(cur);
      if (res.best && res.bestScore > bestScore) { best = res.best; bestScore = res.bestScore; }
      const atBottom = scrollContainer.scrollTop + scrollContainer.clientHeight >= scrollContainer.scrollHeight - 2;
      const decision = shouldStopScroll({
        iteration: i + 1,
        found: !!(best && bestScore >= threshold),
        atBottom,
        scrollTop: scrollContainer.scrollTop,
        lastScrollTop,
        staleCount: stale,
      });
      stale = decision.staleCount;
      lastScrollTop = scrollContainer.scrollTop;
      if (decision.stop) break;
    }
  }

  if (!best || bestScore < threshold || (!allowPartial && bestScore < 1)) {
    return {
      ok: false,
      reason: 'target_not_found',
      widgetType,
      searched: searchText,
      virtualized,
      visibleOptions: collectVisibleOptions(listbox || document).slice(0, 15).map((x) => (x.textContent || '').trim()).filter(Boolean),
      seenOptionsSample: Array.from(seenTexts).slice(0, 25),
      optionCount: vinfo.optionCount == null ? undefined : vinfo.optionCount,
      nextRecommendation: 'Try a different searchText (shorter/distinctive). The runtime will replan and pick the closest available option from the visible overlay.',
    };
  }

  // 10-11. Click + verify.
  const selectedText = (best.textContent || '').trim();
  await clickOptionLikeUser(best);
  evidence.push('Clicked option: ' + selectedText);

  if (verify) {
    let v = verifyOptionCommitted(el, selectedText, fieldLabel);
    if (!v.committed) {
      await new Promise((r) => setTimeout(r, 250));
      v = verifyOptionCommitted(el, selectedText, fieldLabel);
    }
    if (!v.committed) {
      const stillOpen = findOpenListbox().some((l) => l.textContent && l.textContent.includes(selectedText));
      return {
        ok: false,
        reason: 'not_committed',
        widgetType,
        searched: searchText,
        selectedText,
        virtualized,
        visibleOptions: collectVisibleOptions(listbox || document).slice(0, 10).map((x) => (x.textContent || '').trim()).filter(Boolean),
        seenOptionsSample: Array.from(seenTexts).slice(0, 25),
        nextRecommendation: stillOpen
          ? 'Option clicked but list still open. The runtime will reopen the overlay and replan from the active overlay state.'
          : 'Field did not reflect the value. The runtime needs a fresh active snapshot and will retry internally.',
      };
    }
    evidence.push('Verified committed value: ' + v.evidence);
  }

  return { ok: true, widgetType, searched: searchText, selectedText, finalValue: selectedText, evidence, virtualized };
}

/* eslint-enable no-unused-vars */

// ===========================================================================
// PAGE BUNDLE ASSEMBLY — single source of truth, shipped via toString().
// ===========================================================================

const PAGE_FUNCTIONS = [
  normalizeText,
  tokenizeForMatch,
  scoreOptionMatch,
  matchThreshold,
  shouldStopScroll,
  classifyWidgetType,
  auiVisible,
  auiFieldLabel,
  auiBuildSignals,
  detectAdvancedWidget,
  auiFindSearchInput,
  findOpenListbox,
  findDropdownPortal,
  collectVisibleOptions,
  findScrollableOptionContainer,
  auiVirtualizationInfo,
  clickOptionLikeUser,
  auiTypeInto,
  verifyOptionCommitted,
  __locateField,
  __summarizeWidgetEl,
  __inspectUi,
  __selectOption,
];

/**
 * The full self-contained page-context helper source. The MAX_VIRTUAL_SCROLLS
 * const is prepended because shouldStopScroll / __selectOption reference it by
 * name (Function.prototype.toString does not capture module-scope constants).
 */
export const ADVANCED_UI_PAGE_SOURCE =
  `const MAX_VIRTUAL_SCROLLS = ${MAX_VIRTUAL_SCROLLS};\n` +
  PAGE_FUNCTIONS.map((f) => f.toString()).join('\n');
