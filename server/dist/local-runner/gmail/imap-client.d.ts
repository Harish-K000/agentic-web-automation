/**
 * Gmail IMAP Client (local-runner)
 *
 * Connects to Gmail over IMAP and fetches recent messages for verification
 * flows. Designed to be SAFE:
 *
 *   - Credentials come ONLY from env vars: GMAIL_IMAP_USER / GMAIL_IMAP_APP_PASSWORD
 *     (a Gmail App Password — generated under Google Account → Security → App
 *     passwords; passed as the IMAP `auth.pass`). Never hardcoded.
 *   - Missing credentials → structured blocker (EMAIL_CREDENTIALS_REQUIRED),
 *     not a crash.
 *   - Read-only by default: never deletes or archives. Marking \\Seen is
 *     opt-in (markRead, default false).
 *   - Logs only redacted summaries (timestamp / sender domain / subject /
 *     confidence). Never the body or OTP.
 *
 * Selection + extraction logic lives in verification-mail.ts (pure / testable).
 * This module is the thin I/O layer.
 */
import type { BlockerInfo } from "../../browser-agent/types.js";
import { summarizeCandidate, type EmailContext } from "./verification-mail.js";
export interface ImapCredentials {
    user: string;
    appPassword: string;
}
export interface GmailFetchOptions {
    /** Mailbox to open. Default INBOX. */
    mailbox?: string;
    /** Only consider mail received on/after this date. Default: ctx.sessionStart. */
    since?: Date;
    /** Hard cap on messages scanned (newest first). Default 30. */
    maxMessages?: number;
    /** Mark the selected email \\Seen. Default false (read-only). */
    markRead?: boolean;
    /** Optional logger for REDACTED lines only. */
    log?: (line: string) => void;
}
export type GmailVerificationResult = {
    status: "selected";
    code?: string;
    link?: string;
    kind: "code" | "link";
    summary: ReturnType<typeof summarizeCandidate>;
} | {
    status: "blocked";
    blocker: BlockerInfo;
};
/**
 * Read credentials from the environment. Returns null if either is missing.
 * SECURITY: do not log the password.
 */
export declare function readImapCredentials(env?: NodeJS.ProcessEnv): ImapCredentials | null;
/** The structured blocker returned when credentials are absent. */
export declare function missingCredentialsBlocker(): BlockerInfo;
/**
 * Connect, fetch recent emails, rank them, and return the OTP/link or a
 * structured blocker. Always closes the connection.
 */
export declare function fetchVerification(ctx: EmailContext, opts?: GmailFetchOptions, creds?: ImapCredentials | null): Promise<GmailVerificationResult>;
