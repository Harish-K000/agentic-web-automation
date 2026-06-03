/**
 * Orchestrator — the main task loop.
 *
 * The orchestrator OWNS perception, planning, action, and verification.  No
 * low-level browser tool is ever exposed to an LLM; the orchestrator decides
 * which fields to fill and how, using:
 *
 *   – the active snapshot (overlay-aware perception)
 *   – the platform adapter (Workday / Greenhouse / generic)
 *   – deterministic value resolution from the profile
 *   – the virtual-list scanner / search-prompt handler for hard widgets
 *   – verification after every action
 *   – the loop guard to refuse repeated failing actions
 *   – the recipe store for reusable Webwright-style replay
 *
 * Step cycle:
 *   1. Build active snapshot.
 *   2. If an overlay is active → DismissOverlay or act on the overlay
 *      (e.g. click "Apply Manually").
 *   3. Else map current step → list required fields → resolve values → fill by
 *      intent (text / select / phone-code / search-prompt / radio).
 *   4. Verify each fill; loop-guard on repeated failures.
 *   5. When required count reaches 0 → ClickPrimaryAction (Save and Continue).
 *   6. Verify navigation; detect submitted confirmation → complete.
 *   7. Stop with a structured blocker if the loop guard trips or a field needs
 *      user input.
 */
import { buildActiveSnapshot } from "./perception/active-snapshot.js";
import { dismissOverlay } from "./perception/overlay-detector.js";
import { LoopGuard } from "./loop-guard.js";
import { resolveValue, resolveYesNo } from "./value-resolver.js";
import { verifyNavigated, verifyRequiredDecreased, } from "./verification/verify.js";
import * as workday from "./adapters/workday.js";
import * as generic from "./adapters/generic.js";
import { classifyPrimaryAction, finalSubmitBlocker, checkSensitiveField, } from "../local-runner/safety-policy.js";
const DEFAULT_MAX_STEPS = 60;
export async function runOrchestrator(params) {
    const { task, url, executeTool, profile = {}, maxSteps = DEFAULT_MAX_STEPS, signal, onStep, emailVerifier, snapshotFn, widgetResolver, allowFinalSubmit = false, } = params;
    const loopGuard = new LoopGuard();
    let step = 0;
    let lastLayer = null;
    const sessionStart = new Date();
    // Initial navigation
    if (url) {
        await executeTool("navigate", { url });
        await sleep(1200);
    }
    while (step < maxSteps) {
        step++;
        if (signal?.aborted) {
            return { status: "cancelled", answer: "Task cancelled.", steps: step };
        }
        // ── Perception ──────────────────────────────────────────────────────────
        // When a Playwright-native snapshotFn is injected (Playwright engine path),
        // use it instead of the page-side JS extraction script. Both return the same
        // ActiveLayer shape — the orchestrator is engine-agnostic.
        const layer = snapshotFn
            ? await snapshotFn()
            : await buildActiveSnapshot(executeTool);
        onStep?.({ step, type: "perception", layer: summarizeLayer(layer) });
        const layerKey = `${layer.url}#${layer.fingerprint}`;
        // ── Detect submitted / completion ─────────────────────────────────────────
        if (isApplicationComplete(layer)) {
            onStep?.({ step, type: "complete" });
            return {
                status: "complete",
                answer: `Application submitted (${layer.stepTitle ?? layer.title}).`,
                steps: step,
            };
        }
        // ── Overlay handling ──────────────────────────────────────────────────────
        if (layer.hasOverlay) {
            const result = await handleOverlay(layer, executeTool, loopGuard, layerKey);
            onStep?.({ step, type: "action", action: result.action, result: result.evidence });
            if (result.blocker) {
                return blockedResult(result.blocker, step);
            }
            await sleep(500);
            continue;
        }
        // ── Workday start-application page (no overlay, but Apply Manually buttons) ─
        if (layer.platform === "workday" &&
            layer.buttons.some((b) => /apply manually|autofill with resume/i.test(b.label))) {
            const start = await workday.startApplication(executeTool, layer.url);
            loopGuard.record(layerKey, { type: "StartApplication" }, start.ok);
            if (!start.ok) {
                const blk = loopGuard.check(layerKey, { type: "StartApplication" });
                if (blk)
                    return blockedResult(blk, step);
            }
            await sleep(800);
            continue;
        }
        // ── Sign-in / create-account gate (Workday) ────────────────────────────────
        if (layer.platform === "workday" && isAuthGate(layer)) {
            const authResult = await handleAuthGate(layer, executeTool, profile);
            if (authResult.blocker)
                return blockedResult(authResult.blocker, step);
            await sleep(800);
            continue;
        }
        // ── Email verification (OTP / magic link) ──────────────────────────────────
        // Triggered when the page asks for a code we were emailed, or shows a
        // "check your email" state. Uses the injected emailVerifier (Gmail IMAP).
        if (needsEmailVerification(layer)) {
            const action = { type: "WaitForEmailVerification", fieldLabel: layer.stepTitle };
            const guard = loopGuard.check(layerKey, action);
            if (guard)
                return blockedResult(guard, step);
            onStep?.({ step, type: "action", action });
            const ev = await consumeEmailVerification(layer, executeTool, emailVerifier, { task, sessionStart });
            if (ev.status === "blocked") {
                loopGuard.record(layerKey, action, false, ev.blocker?.errorCode);
                return blockedResult(ev.blocker ?? { errorCode: "EMAIL_NOT_FOUND", message: "No verification email found." }, step);
            }
            loopGuard.record(layerKey, action, true);
            continue;
        }
        // ── Form filling ──────────────────────────────────────────────────────────
        const missingRequired = layer.fields.filter((f) => f.required && !isFilled(f));
        if (missingRequired.length > 0) {
            let madeProgress = false;
            for (const field of missingRequired) {
                if (signal?.aborted)
                    break;
                // Safety: never auto-fill SSN, payment, government ID, DOB, CAPTCHA.
                const sensitive = checkSensitiveField(field.label);
                if (sensitive) {
                    onStep?.({ step, type: "blocker", action: { type: "StopWithBlocker", fieldLabel: field.label } });
                    return blockedResult(sensitive, step);
                }
                const action = planFieldAction(field, profile, layer.platform);
                if (!action)
                    continue; // no value available — leave for now
                const guardBlock = loopGuard.check(layerKey, action);
                if (guardBlock) {
                    // This specific field is stuck — stop with a structured blocker.
                    return blockedResult({
                        ...guardBlock,
                        message: `${guardBlock.message} Field: "${field.label}".`,
                    }, step);
                }
                onStep?.({ step, type: "action", action });
                const fillResult = await executeFieldAction(action, field, executeTool, layer.platform, widgetResolver);
                const succeeded = fillResult.ok;
                loopGuard.record(layerKey, action, succeeded, fillResult.blocker?.errorCode);
                if (succeeded) {
                    madeProgress = true;
                }
                else if (fillResult.blocker?.errorCode === "AMBIGUOUS_MATCH" ||
                    fillResult.blocker?.errorCode === "USER_INPUT_REQUIRED") {
                    // Surface candidates — these need user input, don't loop.
                    return blockedResult(fillResult.blocker, step);
                }
                await sleep(SETTLE_MS);
            }
            // Re-snapshot to check required count dropped
            const after = snapshotFn ? await snapshotFn() : await buildActiveSnapshot(executeTool);
            const verification = verifyRequiredDecreased(layer, after);
            onStep?.({ step, type: "verification", result: verification.evidence });
            if (!madeProgress && !verification.ok) {
                // We tried every field we have a value for and nothing committed.
                // Are the remaining missing fields ones we have no value for?
                const stillMissing = after.fields.filter((f) => f.required && !isFilled(f));
                const unresolvable = stillMissing.filter((f) => !planFieldAction(f, profile, after.platform));
                if (unresolvable.length === stillMissing.length && stillMissing.length > 0) {
                    return blockedResult({
                        errorCode: "USER_INPUT_REQUIRED",
                        message: `Cannot fill required field(s): ${stillMissing
                            .map((f) => `"${f.label}"`)
                            .join(", ")} — no matching profile value.`,
                    }, step);
                }
            }
            lastLayer = after;
            continue;
        }
        // ── All required filled → advance ───────────────────────────────────────────
        const advanceAction = { type: "ClickPrimaryAction", fieldLabel: layer.submitButton?.label };
        // Final-submit safety: never click a final submit unless explicitly allowed.
        // "Next" / "Save and Continue" advances are always permitted.
        const actionKind = classifyPrimaryAction(layer.submitButton?.label);
        if (actionKind === "final_submit" && !allowFinalSubmit) {
            const summary = `${layer.requiredFilled} field(s) filled on "${layer.stepTitle ?? layer.title}"`;
            onStep?.({ step, type: "blocker", action: { type: "SubmitStep", fieldLabel: layer.submitButton?.label } });
            return blockedResult(finalSubmitBlocker(summary), step);
        }
        const advanceBlock = loopGuard.check(layerKey, advanceAction);
        if (advanceBlock)
            return blockedResult(advanceBlock, step);
        onStep?.({ step, type: "action", action: advanceAction });
        const beforeUrl = layer.url;
        const advance = layer.platform === "workday"
            ? await workday.clickSaveAndContinue(executeTool, layer.submitButton?.ref)
            : await generic.clickButton(executeTool, layer.submitButton?.ref ?? "");
        if (!advance.ok) {
            loopGuard.record(layerKey, advanceAction, false);
            if (advance.blocker)
                return blockedResult(advance.blocker, step);
            continue;
        }
        const navVerify = await verifyNavigated(executeTool, beforeUrl, undefined, 4000);
        loopGuard.record(layerKey, advanceAction, navVerify.ok, navVerify.errorType);
        onStep?.({ step, type: "verification", result: navVerify.evidence });
        if (!navVerify.ok) {
            // Did not advance — likely a hidden validation error. Re-snapshot next loop;
            // loop guard will stop us if we keep clicking with no progress.
            await sleep(400);
        }
        lastLayer = layer;
    }
    return {
        status: "max_steps",
        answer: `Reached step limit (${maxSteps}). Last page: ${lastLayer?.stepTitle ?? "unknown"}.`,
        steps: maxSteps,
    };
}
// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------
/**
 * Plan the semantic action for a single field. Returns null if no profile
 * value is available for the field.
 */
export function planFieldAction(field, profile, platform) {
    const intent = workday.classifyFieldIntent(field.label);
    const value = resolveValue(intent, profile);
    // Radio / yes-no questions
    if (field.type === "radio") {
        const yn = resolveYesNo(value) ?? resolveYesNo(field.label.includes("authorized") ? "yes" : undefined);
        if (!yn)
            return null;
        return { type: "SelectOption", fieldLabel: field.label, value: yn };
    }
    if (value == null)
        return null;
    // Phone country code → virtualized
    if (intent === "phoneCountryCode") {
        return { type: "SelectOption", fieldLabel: field.label, value };
    }
    // Search-prompt fields (school/company/fieldOfStudy) are remote typeaheads.
    if (["school", "company", "fieldOfStudy"].includes(intent)) {
        return {
            type: "SearchPromptAndSelect",
            fieldLabel: field.label,
            value,
            searchText: deriveSearch(value),
        };
    }
    // Degree is evidence-based: some Workday degree fields are button/dropdown
    // selects (flat_select), others are search prompts. Route through the generic
    // widget dispatcher (SelectOption → resolveWidget) so it classifies at runtime
    // instead of always assuming a search box — which avoids filling a sibling
    // field's search input when degree has no scoped search box of its own.
    if (intent === "degree") {
        return { type: "SelectOption", fieldLabel: field.label, value };
    }
    // Source dropdown
    if (intent === "howDidYouHear") {
        return { type: "SelectOption", fieldLabel: field.label, value };
    }
    // Dropdowns (state, country, device type, etc.)
    if (field.type.includes("select") ||
        field.type.includes("combobox") ||
        field.type.includes("multiselect") ||
        field.type.includes("prompt") ||
        field.type.includes("listbox")) {
        return { type: "SelectOption", fieldLabel: field.label, value };
    }
    // Plain text
    return { type: "FillField", fieldLabel: field.label, value };
}
export async function executeFieldAction(action, field, executeTool, platform, widgetResolver) {
    const intent = workday.classifyFieldIntent(field.label);
    const value = action.value ?? "";
    if (platform === "workday") {
        switch (action.type) {
            case "FillField":
                return workday.fillTextField(executeTool, field.ref, value);
            case "SearchPromptAndSelect": {
                // Try Click+Catch+Learn via Playwright widget resolver first.
                if (widgetResolver) {
                    const resolved = await widgetResolver.resolveSearchPrompt({
                        fieldRef: field.ref,
                        fieldLabel: field.label,
                        targetValue: value,
                        searchText: action.searchText ?? deriveSearch(value),
                        platform: "workday",
                        intent,
                    });
                    if (resolved !== null) {
                        // Resolver handled it (even if it failed) — don't fall through.
                        if (resolved.ok)
                            return { ok: true };
                        return {
                            ok: false,
                            blocker: {
                                errorCode: resolved.errorCode ?? "VALUE_NOT_COMMITTED",
                                message: resolved.suggestedNextAction ?? `Widget resolver failed for "${field.label}".`,
                                candidates: resolved.candidates?.map((c) => ({ text: c.label, score: c.score })),
                            },
                        };
                    }
                    // resolved === null → no network candidates, fall through to legacy
                }
                return workday.searchPromptAndSelect(executeTool, field.ref, action.searchText ?? deriveSearch(value), value);
            }
            case "SelectOption":
                if (intent === "phoneCountryCode") {
                    // Prefer the network-backed Playwright widget resolver (learns the
                    // values/phone/countryCodes endpoint and enforces the "+1" required
                    // token). Fall back to the legacy virtual-list scan only when the
                    // resolver signals NO_NETWORK_CANDIDATES (returns null).
                    if (widgetResolver?.resolveWidget) {
                        const resolved = await widgetResolver.resolveWidget({
                            fieldRef: field.ref,
                            fieldLabel: field.label,
                            targetValue: value,
                            platform: "workday",
                            intent,
                        });
                        if (resolved !== null) {
                            if (resolved.ok)
                                return { ok: true };
                            return {
                                ok: false,
                                blocker: {
                                    errorCode: resolved.errorCode ?? "VALUE_NOT_COMMITTED",
                                    message: resolved.suggestedNextAction ?? `Widget resolver failed for "${field.label}".`,
                                    candidates: resolved.candidates?.map((c) => ({ text: c.label, score: c.score })),
                                },
                            };
                        }
                    }
                    return workday.selectPhoneCode(executeTool, value);
                }
                if (intent === "howDidYouHear") {
                    // Try generic widget dispatcher first — it classifies the widget
                    // at runtime and routes to the correct resolver (hierarchical,
                    // flat, or search). Falls back to the legacy selectSource path.
                    if (widgetResolver?.resolveWidget) {
                        const resolved = await widgetResolver.resolveWidget({
                            fieldRef: field.ref,
                            fieldLabel: field.label,
                            targetValue: value,
                            platform: "workday",
                            intent,
                        });
                        if (resolved !== null) {
                            if (resolved.ok)
                                return { ok: true };
                            return {
                                ok: false,
                                blocker: {
                                    errorCode: resolved.errorCode ?? "VALUE_NOT_COMMITTED",
                                    message: resolved.suggestedNextAction ?? `Widget resolver failed for "${field.label}".`,
                                    candidates: resolved.candidates?.map((c) => ({ text: c.label, score: c.score })),
                                },
                            };
                        }
                    }
                    return workday.selectSource(executeTool, field.ref, value);
                }
                if (field.type === "radio") {
                    return workday.selectRadioByMeaning(executeTool, field.label, value);
                }
                // For other dropdown intents, try the generic widget dispatcher
                if (widgetResolver?.resolveWidget) {
                    const resolved = await widgetResolver.resolveWidget({
                        fieldRef: field.ref,
                        fieldLabel: field.label,
                        targetValue: value,
                        searchText: action.searchText,
                        platform: "workday",
                        intent,
                    });
                    if (resolved !== null) {
                        if (resolved.ok)
                            return { ok: true };
                        return {
                            ok: false,
                            blocker: {
                                errorCode: resolved.errorCode ?? "VALUE_NOT_COMMITTED",
                                message: resolved.suggestedNextAction ?? `Widget resolver failed for "${field.label}".`,
                                candidates: resolved.candidates?.map((c) => ({ text: c.label, score: c.score })),
                            },
                        };
                    }
                }
                return workday.selectWorkdayOption(executeTool, field.ref, value, action.searchText);
            default:
                return { ok: false, blocker: { errorCode: "USER_INPUT_REQUIRED", message: `Unhandled action ${action.type}` } };
        }
    }
    // Generic / Greenhouse
    switch (action.type) {
        case "FillField":
            return generic.fillTextField(executeTool, field.ref, value);
        case "SelectOption":
        case "SearchPromptAndSelect":
            return generic.selectOption(executeTool, field, value);
        default:
            return { ok: false };
    }
}
// ---------------------------------------------------------------------------
// Overlay handling
// ---------------------------------------------------------------------------
async function handleOverlay(layer, executeTool, loopGuard, layerKey) {
    // Workday "Start Your Application" modal → click Apply Manually
    const applyManually = layer.buttons.find((b) => /apply manually/i.test(b.label));
    if (applyManually) {
        const action = { type: "StartApplication", fieldLabel: "Apply Manually" };
        const guard = loopGuard.check(layerKey, action);
        if (guard)
            return { blocker: guard };
        const r = await workday.startApplication(executeTool, layer.url);
        loopGuard.record(layerKey, action, r.ok, r.blocker?.errorCode);
        return { action, evidence: r.ok ? "Clicked Apply Manually" : "Apply Manually click did not advance" };
    }
    // Generic dismissable overlay
    const action = { type: "DismissOverlay" };
    const guard = loopGuard.check(layerKey, action);
    if (guard)
        return { blocker: guard };
    const dismissed = await dismissOverlay(executeTool);
    loopGuard.record(layerKey, action, dismissed, dismissed ? undefined : "OVERLAY_BLOCKING");
    if (!dismissed) {
        return {
            action,
            blocker: {
                errorCode: "OVERLAY_BLOCKING",
                message: `An overlay ("${layer.overlayTitle ?? layer.overlayType}") is blocking the page and could not be dismissed.`,
            },
        };
    }
    return { action, evidence: "Overlay dismissed" };
}
// ---------------------------------------------------------------------------
// Auth gate
// ---------------------------------------------------------------------------
export function isAuthGate(layer) {
    return (/sign in|create account/i.test(layer.title) ||
        layer.buttons.some((b) => /sign in with email|create account/i.test(b.label)));
}
async function handleAuthGate(layer, executeTool, profile) {
    const email = resolveValue("email", profile);
    const password = profile["password"] ?? profile["account.password"];
    if (!email || !password) {
        return {
            blocker: {
                errorCode: "AUTH_REQUIRED",
                message: "Workday requires an account to apply, but no email/password is in the profile. " +
                    "Provide credentials or sign in manually.",
            },
        };
    }
    // Click "Sign in with email" if present
    const emailBtn = layer.buttons.find((b) => /sign in with email/i.test(b.label));
    if (emailBtn) {
        await executeTool("computer", { action: "left_click", ref: emailBtn.ref });
        await sleep(600);
    }
    // Fill email + password and submit
    await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      const email = ${JSON.stringify(email)};
      const pw = ${JSON.stringify(password)};
      const emailIn = document.querySelector('input[type="email"], input[name*="email" i], input[id*="email" i]');
      const pwIn = document.querySelector('input[type="password"]');
      const set = (el, v) => {
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set(emailIn, email);
      set(pwIn, pw);
      return { filled: !!(emailIn && pwIn) };
    })()`,
    });
    await sleep(300);
    // Click submit
    await executeTool("javascript_tool", {
        action: "javascript_exec",
        text: `(() => {
      for (const b of document.querySelectorAll('button')) {
        if (/^(sign in|submit|create account)/i.test(b.textContent.trim())) { b.click(); return true; }
      }
      return false;
    })()`,
    });
    await sleep(1200);
    return {};
}
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
export function isFilled(f) {
    if (f.type === "checkbox" || f.type === "radio") {
        return f.value === "true" || f.value === "checked";
    }
    if (f.selected.length > 0)
        return true;
    return !!f.value && f.value.trim().length > 0;
}
/** Detect a page that wants an emailed OTP code or magic-link confirmation. */
export function needsEmailVerification(layer) {
    const hay = `${layer.title} ${layer.stepTitle ?? ""} ${layer.fields.map((f) => f.label).join(" ")}`.toLowerCase();
    const wantsCode = /(enter|input).{0,20}code|verification code|one[-\s]?time|otp|we (?:sent|emailed)|check your (?:email|inbox)|confirm your email/.test(hay);
    // Avoid false positives on plain password/login pages: require an explicit
    // code/verification cue, not just the word "email".
    return wantsCode;
}
/** Find the input that should receive an emailed OTP code. */
export function findCodeField(layer) {
    return (layer.fields.find((f) => /code|otp|verification|one[-\s]?time/i.test(f.label)) ||
        layer.fields.find((f) => f.type === "text" && !isFilled(f)));
}
/**
 * Consume one email-verification step: call the injected Gmail verifier, then
 * either navigate the magic link or fill the OTP code into the page. Shared by
 * the orchestrator loop AND the autopilot auth-flow so behavior never drifts.
 *
 * Pure of loop/guard concerns — the caller owns retry/guard bookkeeping.
 */
export async function consumeEmailVerification(layer, executeTool, emailVerifier, hints) {
    if (!emailVerifier) {
        return {
            status: "blocked",
            blocker: {
                errorCode: "EMAIL_CREDENTIALS_REQUIRED",
                message: "This step needs an emailed code/link, but no email verifier is configured. " +
                    "Run with Gmail IMAP credentials (GMAIL_IMAP_USER / GMAIL_IMAP_APP_PASSWORD).",
            },
        };
    }
    const task = hints.task ?? "";
    const verification = await emailVerifier({
        sessionStart: hints.sessionStart,
        company: extractHint(task, "company") || hostnameLabel(layer.url),
        jobTitle: extractHint(task, "job") || extractHint(task, "title"),
        platform: layer.platform,
        applicationUrl: layer.url,
    });
    if (verification.status === "blocked" || (!verification.code && !verification.link)) {
        return {
            status: "blocked",
            blocker: verification.blocker ?? { errorCode: "EMAIL_NOT_FOUND", message: "No verification email found." },
        };
    }
    // Magic link → navigate (only when confidence was high enough to select).
    if (verification.kind === "link" && verification.link) {
        await executeTool("navigate", { url: verification.link, confirm_cross_domain: true });
        await sleep(1200);
        return { status: "advanced" };
    }
    // OTP code → fill the code input via the platform adapter.
    if (verification.code) {
        const codeField = findCodeField(layer);
        if (codeField) {
            const fill = await (layer.platform === "workday"
                ? workday.fillTextField(executeTool, codeField.ref, verification.code)
                : generic.fillTextField(executeTool, codeField.ref, verification.code));
            await sleep(400);
            return { status: "filled", blocker: fill.ok ? undefined : fill.blocker };
        }
        return {
            status: "blocked",
            blocker: {
                errorCode: "USER_INPUT_REQUIRED",
                message: "Got a verification code from email but found no code input on the page.",
            },
        };
    }
    return { status: "blocked", blocker: { errorCode: "EMAIL_NOT_FOUND", message: "No verification email found." } };
}
/** Best-effort hostname label, e.g. "nvidia" from nvidia.wd5.myworkdayjobs.com. */
export function hostnameLabel(url) {
    try {
        const host = new URL(url).hostname;
        return host.split(".")[0];
    }
    catch {
        return undefined;
    }
}
/** Pull a "company: X" / "job title: Y" style hint out of the freeform task. */
export function extractHint(task, key) {
    const re = new RegExp(`${key}[^:]*:\\s*([^\\n,;]+)`, "i");
    const m = task.match(re);
    return m ? m[1].trim() : undefined;
}
export function isApplicationComplete(layer) {
    return /application (submitted|received|complete)|thank you for applying|successfully submitted/i.test(`${layer.title} ${layer.stepTitle ?? ""} ${layer.rawDom?.slice(0, 500) ?? ""}`);
}
export function deriveSearch(value) {
    const words = value.trim().split(/\s+/).filter((w) => w.length >= 3);
    const longest = [...words].sort((a, b) => b.length - a.length)[0];
    return (longest ?? value).slice(0, 12);
}
function blockedResult(blocker, step) {
    return {
        status: "blocked",
        answer: `[${blocker.errorCode}] ${blocker.message}`,
        steps: step,
        blocker,
    };
}
function summarizeLayer(layer) {
    return {
        url: layer.url,
        platform: layer.platform,
        hasOverlay: layer.hasOverlay,
        overlayTitle: layer.overlayTitle,
        stepTitle: layer.stepTitle,
        requiredMissing: layer.requiredMissing,
        requiredFilled: layer.requiredFilled,
    };
}
const SETTLE_MS = 300;
function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
