/**
 * Email Verifier Adapter
 *
 * Adapts the Gmail IMAP client (`fetchVerification`) to the orchestrator's
 * `EmailVerifier` callback shape. The orchestrator stays engine-agnostic — it
 * only knows the EmailVerifier interface, not IMAP.
 *
 * Returns a structured blocker (never throws) when credentials are missing or
 * no/ambiguous email is found, so the orchestrator can surface it cleanly.
 */
import type { EmailVerifier } from "../../browser-agent/types.js";
export interface EmailVerifierOptions {
    /** Mark the chosen email \\Seen (default false → read-only). */
    markRead?: boolean;
    /** Redacted log sink. */
    log?: (line: string) => void;
}
/**
 * Build an EmailVerifier backed by Gmail IMAP. Returns undefined if no
 * credentials are present in the environment, so callers can decide whether to
 * enable email verification at all.
 */
export declare function createGmailVerifier(opts?: EmailVerifierOptions): EmailVerifier | undefined;
