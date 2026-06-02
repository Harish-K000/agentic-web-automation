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
  confidence: number; // 0..1
  reasons: string[];
}

export interface ExtractedVerification {
  /** Numeric OTP / verification code if found. */
  code?: string;
  /** Magic / confirmation link if found. */
  link?: string;
  kind: "code" | "link" | "none";
}

const SUBJECT_CUES = [
  "verif", "verify", "confirm", "code", "one-time", "otp",
  "sign in", "sign-in", "log in", "magic link", "activate",
  "complete your application", "apply", "application",
];

const AMBIGUITY_MARGIN = 0.12;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function senderDomain(from: string): string {
  const m = from.match(/@([A-Za-z0-9.-]+)/);
  return m ? m[1].toLowerCase() : "";
}

/** Hostname → registrable-ish domain (last two labels). */
export function baseDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  return parts.length >= 2 ? parts.slice(-2).join(".") : host.toLowerCase();
}

export function rankEmails(emails: RawEmail[], ctx: EmailContext): RankedEmail[] {
  const appHost = (() => {
    if (!ctx.applicationUrl) return "";
    try {
      return new URL(ctx.applicationUrl).hostname.toLowerCase();
    } catch {
      return "";
    }
  })();
  const appBase = appHost ? baseDomain(appHost) : "";

  const ranked: RankedEmail[] = [];

  for (const email of emails) {
    // 1. Hard filter: must be received after session start.
    if (email.receivedAt.getTime() < ctx.sessionStart.getTime()) continue;

    const reasons: string[] = [];
    let score = 0;

    const sdom = senderDomain(email.from);
    const subj = email.subject.toLowerCase();
    const body = (email.text || "").toLowerCase();

    // 2. Sender domain / company match
    if (ctx.expectedSenderDomain && sdom.includes(ctx.expectedSenderDomain.toLowerCase())) {
      score += 0.35;
      reasons.push("sender matches expected domain");
    } else if (ctx.company && (sdom.includes(slug(ctx.company)) || subj.includes(ctx.company.toLowerCase()) || body.includes(ctx.company.toLowerCase()))) {
      score += 0.22;
      reasons.push("company match");
    } else if (appBase && sdom.includes(appBase.split(".")[0])) {
      score += 0.15;
      reasons.push("sender aligns with application domain");
    }

    // 3. Subject cues
    if (SUBJECT_CUES.some((c) => subj.includes(c))) {
      score += 0.25;
      reasons.push("subject has verification cue");
    }

    // 4. Body contains job title or ATS / application domain
    if (ctx.jobTitle && body.includes(ctx.jobTitle.toLowerCase())) {
      score += 0.2;
      reasons.push("body mentions job title");
    }
    if (appBase && body.includes(appBase)) {
      score += 0.12;
      reasons.push("body references application domain");
    }
    if (ctx.platform && (sdom.includes(ctx.platform.toLowerCase()) || body.includes(ctx.platform.toLowerCase()))) {
      score += 0.1;
      reasons.push("platform match");
    }

    // 5. Recency tie-breaker — newer gets a tiny nudge (bounded so it can't
    //    override real signals). Normalize by 1 hour.
    const ageMin = (Date.now() - email.receivedAt.getTime()) / 60000;
    const recency = Math.max(0, 0.06 - Math.min(ageMin, 360) / 360 * 0.06);
    score += recency;
    if (recency > 0.03) reasons.push("recent");

    // Must contain an actual code or link to be a real verification email.
    const extracted = extractVerification(email);
    if (extracted.kind !== "none") {
      score += 0.15;
      reasons.push(`has ${extracted.kind}`);
    }

    // Keep the RAW (uncapped) score so the ambiguity margin between two
    // candidates reflects discriminating signals (e.g. job-title match) even
    // when several base signals are shared. Display is clamped separately.
    ranked.push({ email, confidence: score, reasons });
  }

  ranked.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return b.email.receivedAt.getTime() - a.email.receivedAt.getTime();
  });

  return ranked;
}

export type SelectionOutcome =
  | { status: "selected"; ranked: RankedEmail; extracted: ExtractedVerification }
  | { status: "ambiguous"; candidates: RankedEmail[] }
  | { status: "not_found" };

/**
 * Choose the verification email. Returns:
 *   - "selected" when the top candidate is clearly best AND has a code/link
 *   - "ambiguous" when the top two are close (within AMBIGUITY_MARGIN)
 *   - "not_found" when nothing qualifies
 *
 * @param minConfidence  Minimum confidence for an unambiguous auto-selection.
 */
export function selectVerificationEmail(
  emails: RawEmail[],
  ctx: EmailContext,
  minConfidence = 0.45
): SelectionOutcome {
  const ranked = rankEmails(emails, ctx);
  if (ranked.length === 0) return { status: "not_found" };

  const top = ranked[0];
  const second = ranked[1];

  // Ambiguous if the top two are close in confidence.
  if (second && top.confidence - second.confidence < AMBIGUITY_MARGIN && top.confidence > 0) {
    return { status: "ambiguous", candidates: ranked.slice(0, 3) };
  }

  if (top.confidence < minConfidence) {
    // Not confident enough — surface candidates rather than guess.
    return ranked.length > 1
      ? { status: "ambiguous", candidates: ranked.slice(0, 3) }
      : { status: "not_found" };
  }

  const extracted = extractVerification(top.email);
  if (extracted.kind === "none") return { status: "not_found" };

  return { status: "selected", ranked: top, extracted };
}

/** Extract OTP code or magic/confirmation link from an email. */
export function extractVerification(email: RawEmail): ExtractedVerification {
  const text = email.text || "";
  const html = email.html || "";

  // 1. Magic / confirmation link — prefer links whose text/href hints verify/confirm/login.
  const link = findVerificationLink(html, text);

  // 2. Numeric OTP — 4 to 8 digit standalone code, optionally near "code".
  const code = findOtpCode(text);

  if (code && (!link || /code|otp|one-?time/i.test(email.subject))) {
    return { code, link, kind: "code" };
  }
  if (link) return { link, code, kind: "link" };
  if (code) return { code, kind: "code" };
  return { kind: "none" };
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

export interface EmailCandidateSummary {
  receivedAt: string;
  senderDomain: string;
  subject: string;
  confidence: number;
}

/** Build a redacted summary (no body, no OTP, sender domain only). */
export function summarizeCandidate(r: RankedEmail): EmailCandidateSummary {
  return {
    receivedAt: r.email.receivedAt.toISOString(),
    senderDomain: senderDomain(r.email.from),
    subject: r.email.subject.slice(0, 140),
    confidence: Math.round(Math.min(1, r.confidence) * 100) / 100, // clamp for display
  };
}

/** A one-line redacted log string — never includes body or code. */
export function redactedLogLine(r: RankedEmail): string {
  return `[mail] ${r.email.receivedAt.toISOString()} from=${senderDomain(r.email.from)} subj="${r.email.subject.slice(0, 60)}" conf=${r.confidence.toFixed(2)}`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function findOtpCode(text: string): string | undefined {
  // Prefer a code adjacent to a cue word.
  const cued = text.match(/(?:code|otp|one[-\s]?time(?:\s*password)?|verification\s*code)[^\d]{0,20}(\d{4,8})/i);
  if (cued) return cued[1];
  // Otherwise a standalone 6-digit block (most common) on its own.
  const sixish = text.match(/\b(\d{6})\b/);
  if (sixish) return sixish[1];
  const general = text.match(/\b(\d{4,8})\b/);
  return general ? general[1] : undefined;
}

function findVerificationLink(html: string, text: string): string | undefined {
  const urls = new Set<string>();

  // From HTML anchors, preferring verify/confirm/login href or anchor text.
  const anchorRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gis;
  let m: RegExpExecArray | null;
  const candidates: Array<{ url: string; weight: number }> = [];
  while ((m = anchorRe.exec(html)) !== null) {
    const url = m[1];
    const label = (m[2] || "").replace(/<[^>]+>/g, " ");
    if (!/^https?:\/\//i.test(url)) continue;
    let weight = 0;
    if (/verif|confirm|activate|magic|login|sign[-\s]?in|complete/i.test(url)) weight += 2;
    if (/verif|confirm|activate|magic|log\s?in|sign\s?in|complete|continue/i.test(label)) weight += 2;
    candidates.push({ url, weight });
    urls.add(url);
  }

  // From plain text.
  const textUrlRe = /https?:\/\/[^\s<>"')]+/gi;
  while ((m = textUrlRe.exec(text)) !== null) {
    const url = m[0];
    let weight = 0;
    if (/verif|confirm|activate|magic|login|sign[-\s]?in|complete/i.test(url)) weight += 2;
    candidates.push({ url, weight });
    urls.add(url);
  }

  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.weight - a.weight);
  // Only return a link if there's at least a hint it's a verification link,
  // OR there is exactly one link in the message.
  if (candidates[0].weight > 0) return candidates[0].url;
  if (urls.size === 1) return [...urls][0];
  return candidates[0].url;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}
