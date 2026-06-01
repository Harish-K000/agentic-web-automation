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
import type { ActiveLayer, ExecuteToolFn, EmailVerifier } from "../../browser-agent/types.js";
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
/** Sign in to an existing account (email + password). */
export declare function handleSignIn(layer: ActiveLayer, deps: AuthFlowDeps): Promise<HandlerResult>;
/** Create a new account, then consume the email verification step. */
export declare function handleSignUp(layer: ActiveLayer, deps: AuthFlowDeps): Promise<HandlerResult>;
