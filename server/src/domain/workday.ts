/**
 * domain/workday.ts — Workday competence as deterministic tool implementations.
 *
 * Each exported function is the implementation of one LLM-callable Workday tool.
 * They receive a CdpLike session and element backendNodeIds (from the snapshot),
 * not CSS selectors or data-hanzi-id refs.
 *
 * Hard-won Workday knowledge preserved here (never in the loop):
 *   - URL /apply vs /details fix (startApplication)
 *   - Virtual-list scroll-by-index for phone-code (selectPhoneCode)
 *   - insertText + Enter for school/company/degree search prompts (searchPrompt)
 *   - Radio-by-meaning for work-auth, sponsorship, etc. (selectRadio)
 *   - Save and Continue click + navigation verify (saveAndContinue)
 *
 * Ported from browser-agent/adapters/workday.ts. The mechanism changes
 * (cdp.send instead of executeTool) but the page-side JS is identical.
 */

import type { CdpLike } from "../browser/cdp.js";
import { fillField, clickElement } from "../action/act.js";
import { selectFromVirtualList, autoSelect, rankCandidates } from "../action/widgets.js";

export interface WorkdayResult {
  ok: boolean;
  errorCode?: string;
  message?: string;
  candidates?: Array<{ text: string; score: number }>;
}

// ---------------------------------------------------------------------------
// URL normalisation (pure — no I/O)
// ---------------------------------------------------------------------------

/**
 * Convert a Workday /details/ URL to the /job/.../apply URL that renders the
 * application form in the main document (not a React portal invisible to
 * the AX tree).
 */
export function buildApplyUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const p = u.pathname;

    // Form 1: /en-US/<tenant>/details/<slug>
    // → /en-US/<tenant>/job/<location?>/<slug>/apply
    // We can't know the location segment, so go directly to /apply suffix
    const detailsSimple = p.match(/^(\/[^/]+\/[^/]+)\/details\/(.+)$/);
    if (detailsSimple) {
      u.pathname = `${detailsSimple[1]}/job/${detailsSimple[2]}/apply`;
      u.search = "";
      return u.toString();
    }

    // Form 2: /details/UUID/job/NNN → /job/NNN/apply (older Workday URLs)
    const detailsLegacy = p.match(/\/details\/[^/]+\/job\/([^/]+)/);
    if (detailsLegacy) {
      u.pathname = `/job/${detailsLegacy[1]}/apply`;
      u.search = "";
      return u.toString();
    }
  } catch { /* ignore malformed */ }
  return null;
}

/**
 * Classify a Workday field label into a semantic intent for value resolution.
 * Returns the intent string if recognised, or "other".
 */
export function classifyWorkdayIntent(label: string): string {
  const l = label.toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();
  const M: Array<[RegExp, string]> = [
    [/^first name|given name/, "firstName"],
    [/^last name|family name|surname/, "lastName"],
    [/^middle name/, "middleName"],
    [/^preferred name|nickname/, "preferredName"],
    [/email/, "email"],
    [/address line 1|street address/, "addressLine1"],
    [/address line 2/, "addressLine2"],
    [/\bcity\b/, "city"],
    [/\bstate\b|\bprovince\b/, "state"],
    [/\bcountry\b/, "country"],
    [/postal|zip/, "postalCode"],
    [/phone.*code|country.*code|calling code/, "phoneCountryCode"],
    [/phone|mobile|telephone/, "phoneNumber"],
    [/extension/, "phoneExtension"],
    [/device.*type|phone.*type/, "phoneDeviceType"],
    [/how did you hear|source|referral/, "howDidYouHear"],
    [/previous.*employee|former.*employ|worked.*before/, "isPreviousWorker"],
    [/linkedin/, "linkedin"],
    [/\bwebsite|portfolio|github/, "website"],
    [/resume|cv/, "resume"],
    [/cover letter/, "coverLetter"],
    [/school|university|college|institution/, "school"],
    [/degree|education.*type/, "degree"],
    [/field.*study|major|concentration/, "fieldOfStudy"],
    [/graduation|grad date/, "graduationDate"],
    [/company|employer/, "company"],
    [/job title|position|role/, "jobTitle"],
    [/start date/, "startDate"],
    [/end date/, "endDate"],
    [/currently.*work|still.*employ/, "currentlyWorking"],
    [/authorized.*work|work.*authorized|legally.*authorized/, "workAuthStatus"],
    [/sponsorship|visa.*sponsor/, "requireSponsorship"],
    [/veteran/, "veteranStatus"],
    [/disability/, "disabilityStatus"],
    [/gender/, "gender"],
    [/race|ethnicity/, "ethnicity"],
  ];
  for (const [re, intent] of M) {
    if (re.test(l)) return intent;
  }
  return "other";
}

// ---------------------------------------------------------------------------
// Start Application
// ---------------------------------------------------------------------------

export async function workdayStartApplication(cdp: CdpLike, currentUrl: string): Promise<WorkdayResult> {
  const applyUrl = buildApplyUrl(currentUrl);
  if (applyUrl && applyUrl !== currentUrl) {
    await cdp.send("Page.navigate", { url: applyUrl });
    await sleep(1000);
  }

  const clicked = await evaluate<{ clicked: boolean }>(cdp, `(() => {
    for (const btn of document.querySelectorAll('button')) {
      const t = btn.textContent.replace(/\\s+/g,' ').trim();
      if (/apply manually/i.test(t)) { btn.click(); return { clicked: true }; }
    }
    for (const btn of document.querySelectorAll('button')) {
      const t = btn.textContent.replace(/\\s+/g,' ').trim();
      if (/^apply$/i.test(t)) { btn.click(); return { clicked: true }; }
    }
    return { clicked: false };
  })()`);

  await sleep(600);
  return { ok: clicked?.clicked === true };
}

// ---------------------------------------------------------------------------
// React-compatible text fill (execCommand insertText)
// ---------------------------------------------------------------------------

export async function workdayFillText(cdp: CdpLike, backendNodeId: number, value: string): Promise<WorkdayResult> {
  // Focus the element first
  const { ok: focusOk } = await focusByBackendId(cdp, backendNodeId);
  if (!focusOk) {
    // Fall back to generic fill
    const r = await fillField(cdp, backendNodeId, value);
    return { ok: r.ok, message: r.output };
  }

  // Use execCommand insertText — triggers React synthetic events reliably
  const filled = await evaluate<{ ok: boolean; value?: string }>(cdp, `(() => {
    const el = document.activeElement;
    if (!el || !('value' in el)) return { ok: false };
    el.select && el.select();
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
    document.execCommand('insertText', false, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: el.value };
  })()`);

  if (filled?.ok) return { ok: true };

  // Fallback: generic CDP fill
  const r = await fillField(cdp, backendNodeId, value);
  return { ok: r.ok, message: r.output };
}

// ---------------------------------------------------------------------------
// Search Prompt (school / company / degree / field-of-study)
// ---------------------------------------------------------------------------

export async function workdaySearchPrompt(
  cdp: CdpLike,
  backendNodeId: number,
  searchText: string,
  targetValue: string,
): Promise<WorkdayResult> {
  // Step 1: focus the field via backendNodeId
  await focusByBackendId(cdp, backendNodeId);
  await sleep(150);

  // Step 2: clear + type via insertText
  await evaluate(cdp, `(() => {
    const el = document.activeElement;
    if (!el) return;
    el.select && el.select();
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
    document.execCommand('insertText', false, ${JSON.stringify(searchText)});
  })()`);
  await sleep(200);

  // Step 3: press Enter to trigger remote fetch
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
  });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter" });

  // Step 4: wait for listbox options
  let resultsAvailable = false;
  for (let i = 0; i < 12; i++) {
    await sleep(250);
    const count = await evaluate<number>(cdp, `(() => {
      const c = document.querySelector('[data-automation-id="activeListContainer"],[role="listbox"]');
      return c ? c.querySelectorAll('[role="option"],[data-automation-id="menuItem"]').length : 0;
    })()`);
    if ((count ?? 0) > 0) { resultsAvailable = true; break; }
  }

  if (!resultsAvailable) {
    return { ok: false, errorCode: "REMOTE_SEARCH_NO_RESULTS", message: `Search "${searchText}" returned no results` };
  }

  // Step 5: check for virtualized list
  const virtInfo = await evaluate<{ virtualized: boolean; totalRows: number; mounted: number }>(cdp, `(() => {
    const c = document.querySelector('[data-automation-id="activeListContainer"],[role="listbox"]');
    if (!c) return { virtualized: false, totalRows: 0, mounted: 0 };
    const first = c.querySelector('[aria-setsize]');
    const sz = first ? parseInt(first.getAttribute('aria-setsize') || '0', 10) : 0;
    const mounted = c.querySelectorAll('[role="option"],[data-automation-id="menuItem"]').length;
    return { virtualized: sz > mounted + 2, totalRows: sz, mounted };
  })()`);

  if (virtInfo?.virtualized) {
    const r = await selectFromVirtualList(cdp, '[data-automation-id="activeListContainer"]', targetValue);
    return { ok: r.ok, errorCode: r.errorCode, message: r.message, candidates: r.candidates };
  }

  // Step 6: non-virtualized — rank and click
  const items = await evaluate<Array<{ label: string }>>(cdp, `(() => {
    const c = document.querySelector('[data-automation-id="activeListContainer"],[role="listbox"]');
    if (!c) return [];
    return Array.from(c.querySelectorAll('[role="option"],[data-automation-id="menuItem"],li'))
      .map(el => ({ label: el.textContent.replace(/\\s+/g,' ').trim() }))
      .filter(x => x.label);
  })()`);

  const labels = (items ?? []).map((i) => i.label);
  if (!labels.length) {
    return { ok: false, errorCode: "REMOTE_SEARCH_NO_RESULTS", message: `No options after search "${searchText}"` };
  }

  const best = autoSelect(targetValue, labels);
  if (!best) {
    const ranked = rankCandidates(targetValue, labels);
    return {
      ok: false,
      errorCode: "AMBIGUOUS_MATCH",
      message: `No confident match for "${targetValue}" among [${labels.slice(0, 5).join(", ")}]`,
      candidates: ranked.slice(0, 3).map((r) => ({ text: r.text, score: r.score })),
    };
  }

  const clicked = await evaluate<{ clicked: boolean }>(cdp, `(() => {
    const c = document.querySelector('[data-automation-id="activeListContainer"],[role="listbox"]');
    if (!c) return { clicked: false };
    const target = ${JSON.stringify(best.toLowerCase())};
    for (const el of c.querySelectorAll('[role="option"],[data-automation-id="menuItem"],li')) {
      const t = el.textContent.replace(/\\s+/g,' ').trim().toLowerCase();
      if (t === target || t.includes(target) || target.includes(t)) { el.click(); return { clicked: true }; }
    }
    return { clicked: false };
  })()`);

  await sleep(300);
  return { ok: clicked?.clicked === true, message: clicked?.clicked ? undefined : `Could not click "${best}"` };
}

// ---------------------------------------------------------------------------
// Phone Code (virtualized list)
// ---------------------------------------------------------------------------

export async function workdaySelectPhoneCode(cdp: CdpLike, target: string): Promise<WorkdayResult> {
  // Open the phone code field
  await evaluate(cdp, `(() => {
    const sel = 'input[id*="phoneCode" i], input[id*="countryPhoneCode" i], ' +
      'input[data-uxi-widget-type="selectinput"][placeholder*="country" i]';
    const el = document.querySelector(sel);
    if (el) { el.focus(); el.click(); return; }
    for (const lbl of document.querySelectorAll('label,[data-automation-id="formFieldLabel"]')) {
      if (/phone code|country.*code|calling code/i.test(lbl.textContent)) {
        const inp = lbl.closest('[data-automation-id]')?.querySelector('input');
        if (inp) { inp.focus(); inp.click(); }
      }
    }
  })()`);
  await sleep(300);

  const r = await selectFromVirtualList(cdp, '[data-automation-id="activeListContainer"]', target);
  return { ok: r.ok, errorCode: r.errorCode, message: r.message, candidates: r.candidates };
}

// ---------------------------------------------------------------------------
// Save and Continue
// ---------------------------------------------------------------------------

export async function workdaySaveAndContinue(cdp: CdpLike, backendNodeId?: number): Promise<WorkdayResult> {
  if (backendNodeId) {
    const r = await clickElement(cdp, backendNodeId);
    return { ok: r.ok, message: r.output };
  }

  // Find by label
  const clicked = await evaluate<{ clicked: boolean; url: string }>(cdp, `(() => {
    const ADVANCE_RE = /save and continue|save & continue|next step|next|continue|review/i;
    for (const btn of document.querySelectorAll('button,[role="button"]')) {
      const t = btn.textContent.replace(/\\s+/g,' ').trim();
      if (ADVANCE_RE.test(t) && !btn.disabled) {
        btn.click();
        return { clicked: true, url: location.href };
      }
    }
    return { clicked: false, url: location.href };
  })()`);

  return { ok: clicked?.clicked === true };
}

// ---------------------------------------------------------------------------
// Radio by meaning
// ---------------------------------------------------------------------------

export async function workdaySelectRadio(
  cdp: CdpLike,
  fieldLabel: string,
  answer: string,
): Promise<WorkdayResult> {
  const isYes = /^(yes|true|1)$/i.test(answer.trim());
  const clicked = await evaluate<{ clicked: boolean }>(cdp, `(() => {
    const fl = ${JSON.stringify(fieldLabel.toLowerCase())};
    const isYes = ${isYes};
    let scope = null;
    for (const el of document.querySelectorAll('fieldset,[data-automation-id*="field"],[role="group"]')) {
      const txt = el.textContent.replace(/\\s+/g,' ').trim().toLowerCase();
      if (txt.includes(fl.slice(0, 30))) { scope = el; break; }
    }
    if (!scope) scope = document.body;
    for (const r of scope.querySelectorAll('input[type="radio"],[role="radio"]')) {
      const val = (r.getAttribute('value') || r.getAttribute('aria-label') || r.id || '').toLowerCase();
      const lbl = r.closest('label') || document.querySelector('label[for="' + CSS.escape(r.id || '') + '"]');
      const lblTxt = (lbl ? lbl.textContent : val).toLowerCase();
      const matchesYes = /yes|true|1/.test(val) || /yes/.test(lblTxt);
      const matchesNo = /no|false|0/.test(val) || /no/.test(lblTxt);
      if ((isYes && matchesYes) || (!isYes && matchesNo)) { r.click(); return { clicked: true }; }
    }
    return { clicked: false };
  })()`);

  return { ok: clicked?.clicked === true, message: clicked?.clicked ? undefined : `Radio for "${fieldLabel}" not found` };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function focusByBackendId(cdp: CdpLike, backendNodeId: number): Promise<{ ok: boolean }> {
  try {
    const res = await cdp.send<any>("DOM.resolveNode", { backendNodeId });
    const objectId = res?.object?.objectId;
    if (!objectId) return { ok: false };
    await cdp.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: "function() { this.focus(); this.click(); }",
      returnByValue: true,
    });
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

async function evaluate<T>(cdp: CdpLike, expression: string): Promise<T | null> {
  try {
    const res = await cdp.send<any>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) return null;
    return res?.result?.value ?? null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
