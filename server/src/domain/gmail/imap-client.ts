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

import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { BlockerInfo } from "../../agent/types.js";
import {
  selectVerificationEmail,
  summarizeCandidate,
  redactedLogLine,
  type RawEmail,
  type EmailContext,
  type SelectionOutcome,
} from "./verification-mail.js";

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

export type GmailVerificationResult =
  | { status: "selected"; code?: string; link?: string; kind: "code" | "link"; summary: ReturnType<typeof summarizeCandidate> }
  | { status: "blocked"; blocker: BlockerInfo };

/**
 * Read credentials from the environment. Returns null if either is missing.
 * SECURITY: do not log the password.
 */
export function readImapCredentials(env: NodeJS.ProcessEnv = process.env): ImapCredentials | null {
  const user = env.GMAIL_IMAP_USER?.trim();
  const appPassword = env.GMAIL_IMAP_APP_PASSWORD?.trim();
  if (!user || !appPassword) return null;
  return { user, appPassword };
}

/** The structured blocker returned when credentials are absent. */
export function missingCredentialsBlocker(): BlockerInfo {
  return {
    errorCode: "EMAIL_CREDENTIALS_REQUIRED",
    message:
      "Gmail verification needs IMAP credentials. Set GMAIL_IMAP_USER and " +
      "GMAIL_IMAP_APP_PASSWORD (a Gmail App Password) in the environment, then retry. " +
      "Credentials are read only from env — never stored.",
  };
}

/**
 * Connect, fetch recent emails, rank them, and return the OTP/link or a
 * structured blocker. Always closes the connection.
 */
export async function fetchVerification(
  ctx: EmailContext,
  opts: GmailFetchOptions = {},
  creds: ImapCredentials | null = readImapCredentials()
): Promise<GmailVerificationResult> {
  if (!creds) {
    return { status: "blocked", blocker: missingCredentialsBlocker() };
  }

  const log = opts.log ?? (() => {});
  const since = opts.since ?? ctx.sessionStart;
  const maxMessages = opts.maxMessages ?? 30;

  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: creds.user, pass: creds.appPassword },
    logger: false, // never let the library log credentials/bodies
  });

  let emails: RawEmail[] = [];
  try {
    await client.connect();
    const lock = await client.getMailboxLock(opts.mailbox ?? "INBOX");
    try {
      // Search recent messages only (server-side date filter).
      const uids = (await client.search({ since }, { uid: true })) || [];
      const recent = uids.slice(-maxMessages); // newest tail

      for await (const msg of client.fetch(
        recent.length ? recent : { since },
        { uid: true, envelope: true, internalDate: true, source: true },
        { uid: true }
      )) {
        try {
          const parsed = await simpleParser(msg.source as Buffer);
          emails.push({
            id: msg.uid,
            receivedAt: toDate(msg.internalDate) ?? parsed.date ?? new Date(0),
            from: parsed.from?.text ?? msg.envelope?.from?.[0]?.address ?? "",
            subject: parsed.subject ?? msg.envelope?.subject ?? "",
            text: parsed.text ?? "",
            html: typeof parsed.html === "string" ? parsed.html : undefined,
          });
        } catch {
          /* skip unparseable message */
        }
      }
    } finally {
      lock.release();
    }
  } catch (err: any) {
    await safeLogout(client);
    return {
      status: "blocked",
      blocker: {
        errorCode: "EMAIL_NOT_FOUND",
        message: `Gmail IMAP error: ${redactError(err)}`,
      },
    };
  }

  const outcome: SelectionOutcome = selectVerificationEmail(emails, ctx);

  // Redacted logging only.
  if (outcome.status === "selected") log(redactedLogLine(outcome.ranked));
  else if (outcome.status === "ambiguous")
    for (const c of outcome.candidates) log(redactedLogLine(c));

  if (outcome.status === "not_found") {
    await safeLogout(client);
    return {
      status: "blocked",
      blocker: {
        errorCode: "EMAIL_NOT_FOUND",
        message: `No verification email found after ${since.toISOString()} matching the application context.`,
      },
    };
  }

  if (outcome.status === "ambiguous") {
    await safeLogout(client);
    return {
      status: "blocked",
      blocker: {
        errorCode: "EMAIL_AMBIGUOUS",
        message:
          "Multiple plausible verification emails found — not opening one automatically. " +
          "Confirm which to use.",
        // candidates available via outcome.candidates — not stored in BlockerInfo
      },
    };
  }

  // selected — optionally mark read (never delete/archive).
  if (opts.markRead) {
    try {
      await client.messageFlagsAdd({ uid: String(outcome.ranked.email.id) }, ["\\Seen"], { uid: true });
    } catch {
      /* best-effort */
    }
  }

  await safeLogout(client);

  return {
    status: "selected",
    code: outcome.extracted.code,
    link: outcome.extracted.link,
    kind: outcome.extracted.kind === "link" ? "link" : "code",
    summary: summarizeCandidate(outcome.ranked),
  };
}

/** Coerce imapflow's internalDate (Date | string | undefined) to a Date. */
function toDate(v: unknown): Date | undefined {
  if (v instanceof Date) return v;
  if (typeof v === "string" || typeof v === "number") {
    const d = new Date(v);
    return isNaN(d.getTime()) ? undefined : d;
  }
  return undefined;
}

async function safeLogout(client: ImapFlow): Promise<void> {
  try {
    await client.logout();
  } catch {
    /* ignore */
  }
}

/** Redact anything that looks like the app password from an error message. */
function redactError(err: any): string {
  const msg = String(err?.message ?? err);
  const user = process.env.GMAIL_IMAP_USER ?? "";
  const pw = process.env.GMAIL_IMAP_APP_PASSWORD ?? "";
  let out = msg;
  if (pw) out = out.split(pw).join("***");
  if (user) out = out.split(user).join("<user>");
  return out;
}
