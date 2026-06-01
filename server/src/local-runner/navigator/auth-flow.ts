/**
 * Auth Flow — autonomous sign-IN and sign-UP for the navigator.
 *
 * handleSignIn lifts the orchestrator's existing email/password gate (without
 * the Workday-only precondition, since the classifier already said "login").
 * handleSignUp creates a new account: fills name/email/password/confirm + ToS,
 * submits, then drives email verification via the shared
 * `consumeEmailVerification` helper (Gmail IMAP OTP / magic link).
 *
 * Credentials come from the profile; when a site needs a new account and the
 * profile has no password, one is generated and persisted per host via
 * PasswordStore so re-runs are idempotent.
 */

import type { ActiveLayer, BlockerInfo, ExecuteToolFn, EmailVerifier } from "../../browser-agent/types.js";
import { resolveValue } from "../../browser-agent/value-resolver.js";
import { consumeEmailVerification, needsEmailVerification } from "../../browser-agent/orchestrator.js";
import type { HandlerResult } from "./navigator.js";
import type { PasswordStore } from "./password-store.js";

export interface AuthFlowDeps {
  executeTool: ExecuteToolFn;
  profile: Record<string, any>;
  snapshot: () => Promise<ActiveLayer>;
  emailVerifier?: EmailVerifier;
  passwordStore?: PasswordStore;
  task?: string;
  sessionStart: Date;
  onPayload?: (event: Record<string, any>) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function resolvePassword(deps: AuthFlowDeps, url: string, email?: string): string | undefined {
  const fromProfile =
    deps.profile?.credentials?.password ?? deps.profile?.["password"] ?? deps.profile?.["account.password"];
  if (fromProfile) return String(fromProfile);
  if (deps.passwordStore) return deps.passwordStore.getOrCreate(url, email).password;
  return undefined;
}

/** Sign in to an existing account (email + password). */
export async function handleSignIn(layer: ActiveLayer, deps: AuthFlowDeps): Promise<HandlerResult> {
  const email = resolveValue("email", deps.profile);
  const password = resolvePassword(deps, layer.url, email);

  if (!email || !password) {
    return {
      ok: false,
      blocker: {
        errorCode: "AUTH_REQUIRED",
        message: "Sign-in requires an email/password, but none is in the profile. Provide credentials or sign in manually.",
      },
    };
  }

  // Click "Sign in with email" if the page gates behind it.
  const emailBtn = layer.buttons.find((b) => /sign in with email/i.test(b.label));
  if (emailBtn) {
    await deps.executeTool("computer", { action: "left_click", ref: emailBtn.ref });
    await sleep(600);
  }

  await fillCredentials(deps, { email, password });
  await sleep(300);
  await clickAuthSubmit(deps, /^(sign in|log ?in|submit|continue)/i);
  await sleep(1200);
  deps.onPayload?.({ type: "navigator_sign_in", host: hostOf(layer.url) });
  return { ok: true };
}

/** Create a new account, then consume the email verification step. */
export async function handleSignUp(layer: ActiveLayer, deps: AuthFlowDeps): Promise<HandlerResult> {
  const email = resolveValue("email", deps.profile);
  if (!email) {
    return { ok: false, blocker: { errorCode: "AUTH_REQUIRED", message: "Sign-up requires an email in the profile." } };
  }
  const password = resolvePassword(deps, layer.url, email);
  if (!password) {
    return { ok: false, blocker: { errorCode: "AUTH_REQUIRED", message: "Sign-up requires a password (profile or generated)." } };
  }
  const firstName = resolveValue("firstName", deps.profile) ?? deps.profile?.personal?.firstName ?? "";
  const lastName = resolveValue("lastName", deps.profile) ?? deps.profile?.personal?.lastName ?? "";

  await fillCredentials(deps, { email, password, confirmPassword: password, firstName, lastName, acceptTerms: true });
  await sleep(300);
  await clickAuthSubmit(deps, /^(create account|sign ?up|register|get started|continue|submit)/i);
  await sleep(1500);
  deps.onPayload?.({ type: "navigator_sign_up", host: hostOf(layer.url) });

  // Drive email verification if the resulting page asks for an OTP / magic link.
  for (let i = 0; i < 3; i++) {
    const next = await deps.snapshot();
    if (!needsEmailVerification(next)) return { ok: true };
    const ev = await consumeEmailVerification(next, deps.executeTool, deps.emailVerifier, {
      task: deps.task,
      sessionStart: deps.sessionStart,
    });
    deps.onPayload?.({ type: "navigator_signup_email_verification", status: ev.status, blocker: ev.blocker?.errorCode });
    if (ev.status === "blocked") return { ok: false, blocker: ev.blocker };
    await sleep(1000);
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Shared DOM helpers (controlled-setter fills + submit click)
// ---------------------------------------------------------------------------

interface CredentialFill {
  email: string;
  password: string;
  confirmPassword?: string;
  firstName?: string;
  lastName?: string;
  acceptTerms?: boolean;
}

/**
 * Fill auth fields via React-safe controlled-setter injection (sets the native
 * value setter, then dispatches input/change so React/Angular state updates).
 */
async function fillCredentials(deps: AuthFlowDeps, c: CredentialFill): Promise<void> {
  await deps.executeTool("javascript_tool", {
    action: "javascript_exec",
    text: `(() => {
      const data = ${JSON.stringify(c)};
      const set = (el, v) => {
        if (!el || v == null || v === "") return false;
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
        if (setter) setter.call(el, v); else el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      };
      const q = (sel) => document.querySelector(sel);
      // Email / username
      set(q('input[type="email"], input[autocomplete="username"], input[name*="email" i], input[id*="email" i]'), data.email);
      // Passwords — prefer new-password autocomplete; fall back to ordered password inputs.
      const pwInputs = Array.from(document.querySelectorAll('input[type="password"]'));
      const newPw = q('input[autocomplete="new-password"]') || pwInputs[0];
      set(newPw, data.password);
      if (data.confirmPassword) {
        const confirm = q('input[name*="confirm" i], input[id*="confirm" i], input[name*="verify" i]')
          || pwInputs.find(p => p !== newPw);
        set(confirm, data.confirmPassword);
      }
      // Names
      if (data.firstName) set(q('input[autocomplete="given-name"], input[name*="first" i], input[id*="first" i]'), data.firstName);
      if (data.lastName) set(q('input[autocomplete="family-name"], input[name*="last" i], input[id*="last" i]'), data.lastName);
      // Terms / consent checkbox
      if (data.acceptTerms) {
        for (const cb of document.querySelectorAll('input[type="checkbox"]')) {
          const lbl = (cb.closest('label')?.textContent || cb.getAttribute('aria-label') || '').toLowerCase();
          if (/agree|terms|privacy|consent|i have read/.test(lbl) && !cb.checked) { cb.click(); }
        }
      }
      return { ok: true };
    })()`,
  });
}

/** Click the auth submit button whose visible text matches `pattern`. */
async function clickAuthSubmit(deps: AuthFlowDeps, pattern: RegExp): Promise<void> {
  await deps.executeTool("javascript_tool", {
    action: "javascript_exec",
    text: `(() => {
      const re = ${pattern.toString()};
      const btns = document.querySelectorAll('button, input[type="submit"], [role="button"]');
      for (const b of btns) {
        const t = (b.textContent || b.value || '').trim();
        if (re.test(t)) { b.click(); return { clicked: t }; }
      }
      return { clicked: null };
    })()`,
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "unknown";
  }
}
