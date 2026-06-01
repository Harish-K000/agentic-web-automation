/**
 * Reusable workflow recipe catalog — a lightweight, extension-safe take on
 * Microsoft Webwright's "successful browser behavior becomes a reusable tool"
 * idea. Instead of crafting external Python CLIs, we store successful UI
 * workflows as parameterized ACTION RECIPES the agent can be reminded of and
 * replay through the existing tools (select_option, form_input, computer, …).
 *
 * A recipe is data, never code — it only ever NAMES tools + inputs with
 * {{placeholder}} parameters, so replaying one hits the same validated tool
 * dispatch path as any other action. There is no eval surface here.
 *
 * Two tiers:
 *   - BUILT_IN_RECIPES: seed catalog shipped with the extension so the very
 *     first run already benefits (no cold-start).
 *   - Learned recipes: persisted in IndexedDB, promoted from successful repeated
 *     flows and demoted (deprioritized) when they accumulate failures.
 *
 * Recipe shape:
 *   {
 *     name, description, domain,            // domain '*' = any
 *     pageFingerprint,                       // optional exact-page key
 *     pattern,                               // widget/page pattern keywords
 *     parameters: { name: 'desc', ... },
 *     steps: [ { tool, input } ],            // input values may use {{param}}
 *     verify: { type, ...rule },
 *     successCount, failureCount,
 *     lastUsedAt, lastVerifiedAt,
 *   }
 */

const DB_NAME = 'hanzi-reusable-recipes';
const DB_VERSION = 1;
const STORE_NAME = 'recipes';
const MAX_ROWS = 300;

let _dbPromise = null;

/**
 * Seed catalog. These mirror flows the advanced-UI tools were built for. They
 * are returned alongside learned recipes; they have no failureCount so they
 * always rank above broken learned ones.
 */
export const BUILT_IN_RECIPES = [
  {
    name: 'workday_select_prompt_option',
    description: 'Select an option from a Workday prompt / selectinput (incl. large virtualized lists like Field of Study).',
    domain: 'myworkdayjobs.com',
    pattern: 'workday prompt selectinput multiselect dropdown field of study school country',
    parameters: { fieldLabel: 'Visible label of the field', value: 'Desired option text', searchText: 'Optional short keyword to type first' },
    steps: [
      { tool: 'select_option', input: { fieldLabel: '{{fieldLabel}}', value: '{{value}}', searchText: '{{searchText}}' } },
    ],
    verify: { type: 'field_value_contains', fieldLabel: '{{fieldLabel}}', text: '{{value}}' },
    builtIn: true,
  },
  {
    name: 'react_select_choose',
    description: 'Choose an option in a React Select / MUI Autocomplete combobox (Greenhouse, Lever, custom React forms).',
    domain: '*',
    pattern: 'react select mui autocomplete combobox listbox portal greenhouse lever',
    parameters: { fieldLabel: 'Visible label of the field', value: 'Desired option text' },
    steps: [
      { tool: 'select_option', input: { fieldLabel: '{{fieldLabel}}', value: '{{value}}', matchMode: 'fuzzy' } },
    ],
    verify: { type: 'field_value_contains', fieldLabel: '{{fieldLabel}}', text: '{{value}}' },
    builtIn: true,
  },
  {
    name: 'inspect_then_select',
    description: 'When unsure of a widget type or whether its list is virtualized: inspect_ui first, then select_option by widgetId.',
    domain: '*',
    pattern: 'unknown widget virtualized ambiguous dropdown inspect',
    parameters: { value: 'Desired option text', searchText: 'Optional short keyword to type first' },
    steps: [
      { tool: 'inspect_ui', input: {} },
      { tool: 'select_option', input: { widgetId: '{{widgetId}}', value: '{{value}}', searchText: '{{searchText}}' } },
    ],
    verify: { type: 'widget_committed', widgetId: '{{widgetId}}', text: '{{value}}' },
    builtIn: true,
  },
];

function openDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('domain', 'domain', { unique: false });
        store.createIndex('lastUsedAt', 'lastUsedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
  return _dbPromise;
}

function tx(db, mode) {
  return db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
}

function asPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function recipeKey(name, domain) {
  return `${(domain || '*').toLowerCase()}::${name}`;
}

function tokenize(text) {
  const set = new Set();
  String(text || '').toLowerCase().split(/[^a-z0-9]+/).forEach((t) => { if (t.length >= 3) set.add(t); });
  return set;
}

function domainMatches(recipeDomain, host) {
  if (!recipeDomain || recipeDomain === '*') return true;
  if (!host) return false;
  const d = recipeDomain.toLowerCase();
  return host === d || host.endsWith('.' + d) || host.includes(d);
}

/**
 * List learned recipes from IDB (best-effort). Returns [] when IDB unavailable.
 */
export async function listLearnedRecipes() {
  try {
    const db = await openDb();
    const rows = await asPromise(tx(db, 'readonly').getAll());
    return rows || [];
  } catch {
    return [];
  }
}

/**
 * Return recipes relevant to a page, ranked. Combines built-ins with learned
 * recipes; de-prioritizes recipes whose failureCount exceeds successCount.
 *
 * @param {Object} opts
 * @param {string} [opts.host]            current hostname
 * @param {string} [opts.fingerprint]     current page fingerprint
 * @param {string} [opts.query]           free-text intent keywords
 * @param {number} [opts.limit]           default 5
 * @returns {Promise<Array<Object>>}
 */
export async function getMatchingRecipes(opts = {}) {
  const host = (opts.host || '').toLowerCase();
  const learned = await listLearnedRecipes();
  const all = [...BUILT_IN_RECIPES, ...learned];
  const queryTerms = tokenize(`${opts.query || ''}`);

  const scored = all
    .filter((r) => domainMatches(r.domain, host))
    .map((r) => {
      const hay = tokenize(`${r.name} ${r.description} ${r.pattern || ''}`);
      let overlap = 0;
      for (const t of queryTerms) if (hay.has(t)) overlap++;
      const fpExact = opts.fingerprint && r.pageFingerprint === opts.fingerprint ? 1 : 0;
      const reliability = (r.successCount || 0) - 2 * (r.failureCount || 0);
      const broken = (r.failureCount || 0) > (r.successCount || 0) + 1;
      return {
        r,
        score:
          (fpExact ? 100000 : 0) +
          (r.domain && r.domain !== '*' ? 5000 : 0) +
          overlap * 1000 +
          (r.builtIn ? 500 : 0) +
          reliability * 100 -
          (broken ? 100000 : 0),
      };
    });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, Math.min(Number(opts.limit) || 5, 10))).map((s) => s.r);
}

/**
 * Promote a successful flow into a learned recipe (upsert + bump successCount).
 */
export async function recordRecipeSuccess(recipe) {
  if (!recipe || !recipe.name) return;
  try {
    const db = await openDb();
    const store = tx(db, 'readwrite');
    const key = recipeKey(recipe.name, recipe.domain);
    const existing = await asPromise(store.get(key));
    const now = Date.now();
    const row = existing
      ? { ...existing, ...recipe, key, successCount: (existing.successCount || 0) + 1, lastUsedAt: now, lastVerifiedAt: now }
      : {
          key,
          name: recipe.name,
          description: recipe.description || '',
          domain: recipe.domain || '*',
          pageFingerprint: recipe.pageFingerprint || '',
          pattern: recipe.pattern || '',
          parameters: recipe.parameters || {},
          steps: recipe.steps || [],
          verify: recipe.verify || null,
          successCount: 1,
          failureCount: 0,
          lastUsedAt: now,
          lastVerifiedAt: now,
        };
    await asPromise(store.put(row));
    await trimIfNeeded();
  } catch {
    /* best-effort */
  }
}

/**
 * Record a failure so a broken recipe is not reused blindly.
 */
export async function recordRecipeFailure(name, domain) {
  if (!name) return;
  try {
    const db = await openDb();
    const store = tx(db, 'readwrite');
    const key = recipeKey(name, domain);
    const existing = await asPromise(store.get(key));
    const now = Date.now();
    if (existing) {
      await asPromise(store.put({ ...existing, failureCount: (existing.failureCount || 0) + 1, lastUsedAt: now }));
    } else {
      // Record a failure even for a built-in so we can demote it locally.
      await asPromise(store.put({
        key, name, domain: domain || '*', description: '', pattern: '',
        parameters: {}, steps: [], verify: null, successCount: 0, failureCount: 1,
        lastUsedAt: now, lastVerifiedAt: null,
      }));
    }
  } catch {
    /* best-effort */
  }
}

async function trimIfNeeded() {
  try {
    const db = await openDb();
    const store = tx(db, 'readwrite');
    const count = await asPromise(store.count());
    if (count <= MAX_ROWS) return;
    const idx = store.index('lastUsedAt');
    const cursorReq = idx.openCursor();
    let toDelete = count - MAX_ROWS;
    await new Promise((resolve, reject) => {
      cursorReq.onsuccess = () => {
        const cur = cursorReq.result;
        if (!cur || toDelete <= 0) { resolve(); return; }
        cur.delete();
        toDelete--;
        cur.continue();
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
  } catch {
    /* best-effort */
  }
}

/** Render recipes as a compact prompt/LLM-readable block. Pure / testable. */
export function renderRecipesForPrompt(recipes) {
  if (!recipes || !recipes.length) return '';
  const lines = ['REUSABLE TOOL RECIPES (proven step sequences — fill the {{params}} and run the steps):'];
  for (const r of recipes) {
    const stats = `success=${r.successCount || 0} fail=${r.failureCount || 0}`;
    const params = Object.keys(r.parameters || {}).join(', ');
    lines.push(`- ${r.name} [${r.domain || '*'}] (${stats}): ${r.description}`);
    if (params) lines.push(`    params: ${params}`);
    (r.steps || []).forEach((s, i) => {
      lines.push(`    ${i + 1}. ${s.tool} ${JSON.stringify(s.input)}`);
    });
    if (r.verify) lines.push(`    verify: ${JSON.stringify(r.verify)}`);
  }
  return lines.join('\n');
}
