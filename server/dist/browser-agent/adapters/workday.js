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
import { selectFromVirtualList } from "../execution/widgets/virtual-list.js";
import { rankCandidates, autoSelect, mapSourceValue } from "../util/fuzzy.js";
const SETTLE_MS = 300;
const ENTER_SETTLE_MS = 1500;
// ---------------------------------------------------------------------------
// StartApplication
// ---------------------------------------------------------------------------
/**
 * Navigate the "Start Your Application" modal.
 * The modal appears after clicking Apply and contains:
 *   "Autofill with Resume" | "Apply Manually" | "Use My Last Application"
 *
 * The Workday-specific fix: navigate to /job/.../apply instead of
 * /details/.../apply so the modal contents appear in the DOM (not as a
 * React portal that is invisible to read_page).
 */
export async function startApplication(executeTool, currentUrl, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    // Normalize URL: /details/ → /job/
    const applyUrl = buildApplyUrl(currentUrl);
    // If the URL needs to change, navigate there first
    if (applyUrl && applyUrl !== currentUrl) {
        await executeTool("navigate", { url: applyUrl, ...tabArgs });
        await sleep(800);
    }
    // Click "Apply Manually" (prefer this over autofill)
    const clickResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      // Find the "Apply Manually" button
      for (const btn of document.querySelectorAll('button')) {
        const t = btn.textContent.replace(/\\s+/g, ' ').trim();
        if (/apply manually/i.test(t)) {
          btn.click();
          return { clicked: true, label: t };
        }
      }
      // Try the Apply button (may open the modal)
      for (const btn of document.querySelectorAll('button')) {
        const t = btn.textContent.replace(/\\s+/g, ' ').trim();
        if (/^apply$/i.test(t)) {
          btn.click();
          return { clicked: true, label: t };
        }
      }
      return { clicked: false };
    })()`,
        ...tabArgs,
    });
    await sleep(600);
    // Verify we advanced past the modal (URL should now include /apply or /applyManually)
    const urlResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: "location.href",
        ...tabArgs,
    });
    const newUrl = urlResult.output ?? "";
    // Require advancement to a MORE specific apply URL (applyManually or a step path),
    // not just the base /apply URL we may have started from.
    const wasAtApply = /\/apply\/?$|\/apply\?/i.test(currentUrl);
    const advanced = wasAtApply
        ? /\/apply\/|applyManually/i.test(newUrl) // must navigate PAST the gateway
        : /\/apply\b/i.test(newUrl); // any /apply path is an advancement
    return {
        ok: advanced || clickResult.output?.clicked === true,
    };
}
/**
 * Fill a plain text field (firstName, lastName, address, city, zip, phone, etc.)
 */
export async function fillTextField(executeTool, ref, value, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    // Click to focus via computer (uses ref from accessibility tree)
    await executeTool("computer", { action: "left_click", ref, ...tabArgs });
    await sleep(80);
    // Clear and fill via real input events (React-compatible)
    const fillResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const el = document.activeElement;
      if (!el || !('value' in el)) return { ok: false, reason: 'no active input' };
      el.select && el.select();
      document.execCommand('selectAll', false);
      document.execCommand('delete', false);
      document.execCommand('insertText', false, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, value: el.value };
    })()`,
        ...tabArgs,
    });
    if (!fillResult.output?.ok) {
        // Fallback: use form_input (legacy path for non-React fields)
        const fallback = await executeTool("form_input", { ref, value, ...tabArgs });
        if (fallback.error) {
            return { ok: false, blocker: { errorCode: "VALUE_NOT_COMMITTED", message: `Could not fill field ref=${ref}: ${fallback.error}` } };
        }
    }
    return { ok: true };
}
// ---------------------------------------------------------------------------
// Phone Code (virtualized list)
// ---------------------------------------------------------------------------
/**
 * Select the country calling code from the virtualized Workday phone-code list.
 * Uses the VirtualList scanner.
 *
 * @param target  e.g. "United States of America (+1)" or just "+1" or "United States"
 */
export async function selectPhoneCode(executeTool, target, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    // First, open the phone code field (click to expand)
    const openResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      // Find the phone code field by common Workday patterns
      const searchEl = document.querySelector(
        '[data-automation-id="searchBox"][placeholder*="phone" i], ' +
        'input[id*="phoneCode" i], ' +
        'input[id*="countryPhoneCode" i], ' +
        'input[data-uxi-widget-type="selectinput"][placeholder*="country" i]'
      );
      if (searchEl) {
        searchEl.focus();
        searchEl.click();
        return { found: true };
      }
      // Try to find by nearby label
      const labels = document.querySelectorAll('label, [data-automation-id="formFieldLabel"]');
      for (const lbl of labels) {
        if (/phone code|country.*code|calling code/i.test(lbl.textContent)) {
          const input = lbl.closest('[data-automation-id]')?.querySelector('input');
          if (input) { input.focus(); input.click(); return { found: true }; }
        }
      }
      return { found: false };
    })()`,
        ...tabArgs,
    });
    await sleep(300);
    // Use virtual list scanner with Workday's activeListContainer
    return selectFromVirtualList(executeTool, '[data-automation-id="activeListContainer"]', target, tabId).then((r) => ({
        ok: r.ok,
        blocker: r.blocker,
    }));
}
// ---------------------------------------------------------------------------
// Generic Workday dropdown (multiselect / prompt)
// ---------------------------------------------------------------------------
/**
 * Select an option from a Workday custom dropdown.
 * Uses keyboard-based real input events — no select_option / form_input.
 *
 * If the field requires a search query (school, company, degree), pass
 * searchText; if omitted it's derived from the target.
 */
export async function selectWorkdayOption(executeTool, ref, target, searchText, tabId) {
    return searchPromptAndSelect(executeTool, ref, searchText ?? deriveSearchText(target), target, tabId);
}
// ---------------------------------------------------------------------------
// Remote Search Prompt
// ---------------------------------------------------------------------------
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
export async function searchPromptAndSelect(executeTool, ref, searchText, target, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    // Step 1: Focus the field and capture its identity for listbox scoping
    const focusResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      // Resolve the element by hanzi ref or data-automation-id
      const el = document.querySelector('[data-hanzi-id="${ref}"]')
        || document.querySelector('[data-automation-id="${ref}"]')
        || (document.querySelectorAll('input, textarea, [contenteditable]')[parseInt("${ref}", 10)] || null);
      if (!el) return { found: false };
      el.focus();
      el.click();
      // Capture the field's widget ID so we can scope the listbox
      const widgetId = el.getAttribute('data-uxi-multiselect-id')
        || el.getAttribute('id')
        || el.getAttribute('aria-controls')
        || null;
      return { found: true, widgetId };
    })()`,
        ...tabArgs,
    });
    // Step 2: Click on the ref using computer to ensure focus in the accessibility tree
    await executeTool("computer", { action: "left_click", ref, ...tabArgs });
    await sleep(150);
    // Step 3: Clear via keyboard then type with real input events
    const clearAndTypeScript = `(() => {
    const el = document.activeElement;
    if (!el) return { ok: false };
    // Clear existing value
    el.select && el.select();
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
    // Type search text via insertText (triggers React onChange)
    document.execCommand('insertText', false, ${JSON.stringify(searchText)});
    return { ok: true };
  })()`;
    await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: clearAndTypeScript,
        ...tabArgs,
    });
    await sleep(200);
    // Step 4: Press Enter to trigger remote search
    await executeTool("computer", { action: "key", text: "Enter", ...tabArgs });
    // Step 5: Wait for results — poll up to 3 s
    const fieldWidgetId = focusResult.output?.widgetId ?? null;
    const buildListboxSelector = (id) => {
        if (!id)
            return `[data-automation-id="activeListContainer"], [role="listbox"]`;
        return [
            `[data-associated-widget="${id}"] [data-automation-id="activeListContainer"]`,
            `[aria-controls="${id}"]`,
            `[data-automation-id="activeListContainer"]`,
            `[role="listbox"]`,
        ].join(", ");
    };
    let resultsAvailable = false;
    for (let i = 0; i < 12; i++) {
        await sleep(250);
        const checkResult = await executeTool("javascript_tool", {
            action: "javascript_exec",
            text: `(() => {
        const sel = ${JSON.stringify(buildListboxSelector(fieldWidgetId))};
        const container = document.querySelector(sel);
        if (!container) return { count: 0 };
        const options = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]');
        return { count: options.length };
      })()`,
            ...tabArgs,
        });
        if ((checkResult.output?.count ?? 0) > 0) {
            resultsAvailable = true;
            break;
        }
    }
    if (!resultsAvailable) {
        return {
            ok: false,
            blocker: {
                errorCode: "REMOTE_SEARCH_NO_RESULTS",
                message: `Search for "${searchText}" returned no results. Try a shorter or different search term.`,
                field: target,
            },
        };
    }
    const listboxSelector = buildListboxSelector(fieldWidgetId);
    // Step 6a: Check for virtualized list
    const isVirtualizedResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const container = document.querySelector(${JSON.stringify(listboxSelector)});
      if (!container) return { virtualized: false };
      const firstOption = container.querySelector('[aria-setsize]');
      const sz = firstOption ? parseInt(firstOption.getAttribute('aria-setsize') || '0', 10) : 0;
      const mounted = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]').length;
      return { virtualized: sz > mounted + 2, totalRows: sz, mounted };
    })()`,
        ...tabArgs,
    });
    if (isVirtualizedResult.output?.virtualized === true) {
        const r = await selectFromVirtualList(executeTool, listboxSelector, target, tabId);
        return { ok: r.ok, blocker: r.blocker };
    }
    // Step 6b: Non-virtualized — collect options and pick best
    const optionsResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const container = document.querySelector(${JSON.stringify(listboxSelector)});
      if (!container) return [];
      const items = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"], li');
      return Array.from(items).map(el => ({
        label: el.textContent.replace(/\\s+/g, ' ').trim(),
        automation: el.getAttribute('data-automation-id') || '',
      })).filter(x => x.label);
    })()`,
        ...tabArgs,
    });
    const items = Array.isArray(optionsResult.output)
        ? optionsResult.output
        : [];
    if (items.length === 0) {
        return { ok: false, blocker: { errorCode: "REMOTE_SEARCH_NO_RESULTS", message: `No options after search for "${searchText}".` } };
    }
    const labels = items.map((i) => i.label);
    const best = autoSelect(target, labels);
    if (!best) {
        const ranked = rankCandidates(target, labels);
        return {
            ok: false,
            blocker: {
                errorCode: "AMBIGUOUS_MATCH",
                message: `No confident match for "${target}" among [${labels.slice(0, 5).join(", ")}].`,
                candidates: ranked.slice(0, 3).map((r) => ({ text: r.text, score: r.score })),
            },
        };
    }
    // Click the best match within the scoped container
    const clickResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const container = document.querySelector(${JSON.stringify(listboxSelector)});
      if (!container) return { clicked: false };
      const target = ${JSON.stringify(best.toLowerCase())};
      const items = container.querySelectorAll('[role="option"], [data-automation-id="menuItem"], li');
      for (const el of items) {
        const t = el.textContent.replace(/\\s+/g, ' ').trim().toLowerCase();
        if (t === target || t.includes(target) || target.includes(t)) {
          el.click();
          return { clicked: true, label: el.textContent.trim() };
        }
      }
      return { clicked: false };
    })()`,
        ...tabArgs,
    });
    await sleep(SETTLE_MS);
    return { ok: clickResult.output?.clicked === true };
}
// ---------------------------------------------------------------------------
// Radio (authorization, sponsorship, previous employee, etc.)
// ---------------------------------------------------------------------------
/**
 * Select a radio button by semantic meaning.
 * @param fieldLabel  Label of the question, e.g. "Are you legally authorized to work?"
 * @param answer      Semantic answer: "yes" | "no" | "true" | "false"
 */
export async function selectRadioByMeaning(executeTool, fieldLabel, answer, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    const isYes = /^(yes|true|1)$/i.test(answer.trim());
    const result = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const fl = ${JSON.stringify(fieldLabel.toLowerCase())};
      const isYes = ${isYes};

      // Find the fieldset or div that contains this question
      let scope = null;
      for (const el of document.querySelectorAll('fieldset, [data-automation-id*="field"], [role="group"]')) {
        const txt = el.textContent.replace(/\\s+/g, ' ').trim().toLowerCase();
        if (txt.includes(fl.slice(0, 30))) { scope = el; break; }
      }
      if (!scope) scope = document.body;

      // Within scope, find Yes/No radios
      const radios = scope.querySelectorAll('input[type="radio"], [role="radio"]');
      for (const r of radios) {
        const val = (r.getAttribute('value') || r.getAttribute('aria-label') || r.id || '').toLowerCase();
        const lbl = (r.closest('label') || document.querySelector('label[for="' + CSS.escape(r.id || '') + '"]'));
        const lblTxt = (lbl ? lbl.textContent : val).toLowerCase();
        const matchesYes = /yes|true|1/.test(val) || /yes/.test(lblTxt);
        const matchesNo = /no|false|0/.test(val) || /no/.test(lblTxt);
        if ((isYes && matchesYes) || (!isYes && matchesNo)) {
          r.click();
          return { clicked: true, value: val };
        }
      }
      return { clicked: false };
    })()`,
        ...tabArgs,
    });
    return { ok: result.output?.clicked === true };
}
// ---------------------------------------------------------------------------
// Source dropdown ("How Did You Hear About Us?")
// ---------------------------------------------------------------------------
export async function selectSource(executeTool, ref, userValue, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    // First get available options
    const optResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      // Click the field to open it
      const input = document.querySelector('[data-automation-id="searchBox"][id*="hear"]')
        || document.querySelector('input[placeholder*="hear" i]');
      if (input) {
        input.click();
        input.focus();
      }
      return { clicked: !!input };
    })()`,
        ...tabArgs,
    });
    await sleep(400);
    // Get visible options
    const optsResult = await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const container = document.querySelector('[data-automation-id="activeListContainer"], [role="listbox"]');
      if (!container) return [];
      return Array.from(container.querySelectorAll('[role="option"], [data-automation-id="menuItem"]'))
        .map(el => el.textContent.replace(/\\s+/g, ' ').trim())
        .filter(Boolean);
    })()`,
        ...tabArgs,
    });
    const options = Array.isArray(optsResult.output) ? optsResult.output : [];
    let mapped = null;
    if (options.length > 0) {
        mapped = mapSourceValue(userValue, options);
    }
    if (!mapped)
        mapped = userValue; // use best fuzzy match or original value
    return selectWorkdayOption(executeTool, ref, mapped, undefined, tabId);
}
// ---------------------------------------------------------------------------
// File upload
// ---------------------------------------------------------------------------
export async function uploadFile(executeTool, filePath, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    // Find file input — returns { found, ref } where ref may be null for hidden inputs
    const findInput = async () => {
        const r = await executeTool("javascript_tool", {
            action: "javascript_exec",
            text: `(() => {
        const input = document.querySelector('input[type="file"]');
        if (input) return { found: true, ref: input.__hanziLocalRef || null };
        for (const el of document.querySelectorAll('*')) {
          if (el.shadowRoot) {
            const si = el.shadowRoot.querySelector('input[type="file"]');
            if (si) return { found: true, ref: si.__hanziLocalRef || null };
          }
        }
        return { found: false, ref: null };
      })()`,
            ...tabArgs,
        });
        return { found: r.output?.found ?? false, ref: r.output?.ref ?? null };
    };
    // First attempt
    let { found, ref } = await findInput();
    // Not in DOM yet — click the "Select file" trigger and wait for it to mount
    if (!found) {
        await executeTool("javascript_tool", {
            action: "javascript_exec",
            text: `(() => {
        const btn = [...document.querySelectorAll('button, [role="button"], label')]
          .find(el => /select file|upload|attach|browse/i.test(el.textContent || ''));
        if (btn) { btn.click(); return { clicked: true }; }
        return { clicked: false };
      })()`,
            ...tabArgs,
        });
        await new Promise((r) => setTimeout(r, 1200));
        ({ found, ref } = await findInput());
    }
    if (!found) {
        return {
            ok: false,
            blocker: {
                errorCode: "DETERMINISTIC_MISS",
                message: "No file input found on the page. Resume upload may be on a different step.",
            },
        };
    }
    // ref may be null for hidden inputs (extension skips them). Pass ref when
    // available; otherwise the Playwright engine falls back to
    // page.locator('input[type="file"]').first() automatically.
    const uploadArgs = { filePath, ...tabArgs };
    if (ref)
        uploadArgs.ref = ref;
    const uploadResult = await executeTool("file_upload", uploadArgs);
    return { ok: !uploadResult.error };
}
// ---------------------------------------------------------------------------
// Save and Continue
// ---------------------------------------------------------------------------
export async function clickSaveAndContinue(executeTool, ref, tabId) {
    const tabArgs = tabId !== undefined ? { tabId } : {};
    if (ref) {
        await executeTool("computer", { action: "left_click", ref, ...tabArgs });
    }
    else {
        // Find the button by text
        const result = await executeTool("javascript_tool", {
            action: "javascript_exec",
            text: `(() => {
        for (const btn of document.querySelectorAll('button')) {
          if (/save and continue|save & continue|next step|submit application/i.test(btn.textContent)) {
            btn.click();
            return { clicked: true, label: btn.textContent.trim() };
          }
        }
        return { clicked: false };
      })()`,
            ...tabArgs,
        });
        if (!result.output?.clicked) {
            return { ok: false, blocker: { errorCode: "DETERMINISTIC_MISS", message: "Save and Continue button not found." } };
        }
    }
    await sleep(600);
    return { ok: true };
}
// ---------------------------------------------------------------------------
// Field intent mapping helpers
// ---------------------------------------------------------------------------
/** Map a field label → WorkdayFieldIntent */
export function classifyFieldIntent(label) {
    const l = label.toLowerCase().replace(/\s+/g, " ").trim();
    if (/first name/i.test(l))
        return "firstName";
    if (/last name|surname/i.test(l))
        return "lastName";
    if (/middle name/i.test(l))
        return "middleName";
    if (/preferred name/i.test(l))
        return "preferredName";
    if (/email/i.test(l))
        return "email";
    if (/address line 1/i.test(l))
        return "addressLine1";
    if (/address line 2/i.test(l))
        return "addressLine2";
    if (/city/i.test(l))
        return "city";
    if (/state|province/i.test(l))
        return "state";
    // Phone country code MUST be checked before plain country/territory, since the
    // label "Country / Territory Phone Code" contains both "country" and "code".
    if (/phone.*code|country.*code|calling code|country.*phone/i.test(l))
        return "phoneCountryCode";
    if (/country.*territory|territory.*country|^country$/i.test(l))
        return "country";
    if (/postal|zip/i.test(l))
        return "postalCode";
    if (/phone.*number|mobile|telephone/i.test(l))
        return "phoneNumber";
    if (/extension/i.test(l))
        return "phoneExtension";
    if (/device type|phone type/i.test(l))
        return "phoneDeviceType";
    if (/hear about|hear of|source/i.test(l))
        return "howDidYouHear";
    if (/previous.*work|former.*employ/i.test(l))
        return "isPreviousWorker";
    if (/linkedin/i.test(l))
        return "linkedin";
    if (/website|portfolio/i.test(l))
        return "website";
    if (/resume|cv/i.test(l))
        return "resume";
    if (/cover letter/i.test(l))
        return "coverLetter";
    if (/school|university|college|institution/i.test(l))
        return "school";
    if (/degree|education level/i.test(l))
        return "degree";
    if (/field of study|major/i.test(l))
        return "fieldOfStudy";
    if (/graduation|grad date/i.test(l))
        return "graduationDate";
    if (/company|employer|organization/i.test(l))
        return "company";
    if (/job title|position|role/i.test(l))
        return "jobTitle";
    if (/start date|from date/i.test(l))
        return "startDate";
    if (/end date|to date/i.test(l))
        return "endDate";
    if (/currently.*work|present/i.test(l))
        return "currentlyWorking";
    if (/description|responsibilities/i.test(l))
        return "workDescription";
    if (/authorized|eligible|work.*status/i.test(l))
        return "workAuthStatus";
    if (/sponsor|visa.*sponsor/i.test(l))
        return "requireSponsorship";
    if (/veteran/i.test(l))
        return "veteranStatus";
    if (/disability|disabled/i.test(l))
        return "disabilityStatus";
    if (/gender/i.test(l))
        return "gender";
    if (/ethnicity|race/i.test(l))
        return "ethnicity";
    if (/legal.*authorized|authorized.*work/i.test(l))
        return "legallyAuthorized";
    if (/visa type|visa status/i.test(l))
        return "visaType";
    return "other";
}
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function buildApplyUrl(url) {
    try {
        const u = new URL(url);
        // /en-US/COMPANY/details/JOB_ID → /en-US/COMPANY/job/JOB_ID/apply
        const detailsMatch = u.pathname.match(/^(\/[^\/]+\/[^\/]+)\/details\/(.+)$/);
        if (detailsMatch) {
            u.pathname = `${detailsMatch[1]}/job/${detailsMatch[2]}/apply`;
            return u.toString();
        }
        // Already in /job/ form — append /apply if missing
        if (/\/job\//.test(u.pathname) && !/\/apply/.test(u.pathname)) {
            u.pathname = u.pathname.replace(/\/?$/, "/apply");
            return u.toString();
        }
        return url;
    }
    catch {
        return null;
    }
}
function deriveSearchText(target) {
    const words = target.trim().split(/\s+/);
    // Use the longest distinctive word, max 12 chars
    const sorted = [...words]
        .filter((w) => w.length >= 3)
        .sort((a, b) => b.length - a.length);
    return sorted[0]?.slice(0, 12) ?? target.slice(0, 12);
}
function tryParse(s) {
    try {
        return JSON.parse(s);
    }
    catch {
        return null;
    }
}
function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
