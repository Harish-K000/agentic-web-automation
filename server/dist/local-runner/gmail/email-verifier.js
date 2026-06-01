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
import { fetchVerification, readImapCredentials } from "./imap-client.js";
/**
 * Build an EmailVerifier backed by Gmail IMAP. Returns undefined if no
 * credentials are present in the environment, so callers can decide whether to
 * enable email verification at all.
 */
export function createGmailVerifier(opts = {}) {
    if (!readImapCredentials())
        return undefined;
    const verifier = async (hints) => {
        const result = await fetchVerification({
            sessionStart: hints.sessionStart,
            company: hints.company,
            jobTitle: hints.jobTitle,
            platform: hints.platform,
            applicationUrl: hints.applicationUrl,
            expectedSenderDomain: hints.expectedSenderDomain,
        }, { markRead: opts.markRead ?? false, log: opts.log });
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
