/**
 * Verification Email Logic (pure — no IMAP, no I/O)
 *
 * Ranks candidate emails for a job-application verification flow and extracts
 * the OTP / magic-link. Kept free of IMAP so it is fully unit-testable with
 * fixtures.
 *
 * SECURITY: this module never logs bodies or OTP codes. Callers build redacted
 * summaries via `summarizeCandidate()`.
 *
 * Ranking signals (in priority order, per spec):
 *   1. received AFTER session start          (hard filter — older emails dropped)
 *   2. sender domain / company match
 *   3. subject contains verification/apply/sign-in/code/magic-link cues
 *   4. body contains job title or ATS / application URL domain
 *   5. newest timestamp                       (tie-breaker)
 *
 * If the top two candidates are close (ambiguous), the caller blocks and shows
 * redacted candidate summaries instead of opening a random email.
 */
export interface RawEmail {
    /** Stable id (IMAP uid). */
    id: string | number;
    receivedAt: Date;
    /** Full from address, e.g. "Workday <noreply@myworkday.com>". */
    from: string;
    subject: string;
    /** Plain-text body. */
    text: string;
    /** HTML body (optional) — used for link extraction. */
    html?: string;
}
export interface EmailContext {
    sessionStart: Date;
    company?: string;
    jobTitle?: string;
    /** ATS platform name, e.g. "workday". */
    platform?: string;
    /** Application URL — its hostname is matched against links/body. */
    applicationUrl?: string;
    /** Known expected sender domain, e.g. "myworkday.com". */
    expectedSenderDomain?: string;
}
export interface RankedEmail {
    email: RawEmail;
    confidence: number;
    reasons: string[];
}
export interface ExtractedVerification {
    /** Numeric OTP / verification code if found. */
    code?: string;
    /** Magic / confirmation link if found. */
    link?: string;
    kind: "code" | "link" | "none";
}
export declare function senderDomain(from: string): string;
/** Hostname → registrable-ish domain (last two labels). */
export declare function baseDomain(host: string): string;
export declare function rankEmails(emails: RawEmail[], ctx: EmailContext): RankedEmail[];
export type SelectionOutcome = {
    status: "selected";
    ranked: RankedEmail;
    extracted: ExtractedVerification;
} | {
    status: "ambiguous";
    candidates: RankedEmail[];
} | {
    status: "not_found";
};
/**
 * Choose the verification email. Returns:
 *   - "selected" when the top candidate is clearly best AND has a code/link
 *   - "ambiguous" when the top two are close (within AMBIGUITY_MARGIN)
 *   - "not_found" when nothing qualifies
 *
 * @param minConfidence  Minimum confidence for an unambiguous auto-selection.
 */
export declare function selectVerificationEmail(emails: RawEmail[], ctx: EmailContext, minConfidence?: number): SelectionOutcome;
/** Extract OTP code or magic/confirmation link from an email. */
export declare function extractVerification(email: RawEmail): ExtractedVerification;
import type { EmailCandidateSummary } from "../../browser-agent/types.js";
/** Build a redacted summary (no body, no OTP, sender domain only). */
export declare function summarizeCandidate(r: RankedEmail): EmailCandidateSummary;
/** A one-line redacted log string — never includes body or code. */
export declare function redactedLogLine(r: RankedEmail): string;
