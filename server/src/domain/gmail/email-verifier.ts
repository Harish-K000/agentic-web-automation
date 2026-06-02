/**
 * domain/gmail/email-verifier.ts — Gmail IMAP → EmailVerifier adapter.
 *
 * Ported from local-runner/gmail/email-verifier.ts. Only change: imports come
 * from the new domain/gmail/types instead of browser-agent/types.
 */

import type { EmailVerifier, EmailVerificationHints, EmailVerificationResult } from "./types.js";
import { fetchVerification, readImapCredentials } from "./imap-client.js";

export interface EmailVerifierOptions {
  markRead?: boolean;
  log?: (line: string) => void;
}

/**
 * Build an EmailVerifier backed by Gmail IMAP. Returns undefined if no
 * credentials are present in the environment.
 */
export function createGmailVerifier(opts: EmailVerifierOptions = {}): EmailVerifier | undefined {
  if (!readImapCredentials()) return undefined;

  const verifier: EmailVerifier = async (
    hints: EmailVerificationHints,
  ): Promise<EmailVerificationResult> => {
    const result = await fetchVerification(
      {
        sessionStart: hints.sessionStart,
        company: hints.company,
        jobTitle: hints.jobTitle,
        platform: hints.platform,
        applicationUrl: hints.applicationUrl,
        expectedSenderDomain: hints.expectedSenderDomain,
      },
      { markRead: opts.markRead ?? false, log: opts.log },
    );

    if (result.status === "blocked") {
      return { status: "blocked", blocker: result.blocker };
    }
    return {
      status: "selected",
      code: result.code,
      link: result.link,
      kind: result.kind,
    };
  };

  return verifier;
}
