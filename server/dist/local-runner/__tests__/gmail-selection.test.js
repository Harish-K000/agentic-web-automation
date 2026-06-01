import { describe, it, expect } from "vitest";
import { selectVerificationEmail, extractVerification, rankEmails, summarizeCandidate, redactedLogLine, } from "../gmail/verification-mail.js";
const T0 = new Date("2026-05-31T12:00:00Z");
const after = (mins) => new Date(T0.getTime() + mins * 60_000);
const before = (mins) => new Date(T0.getTime() - mins * 60_000);
const baseCtx = {
    sessionStart: T0,
    company: "Acme",
    jobTitle: "Senior Engineer",
    platform: "workday",
    applicationUrl: "https://acme.wd5.myworkdayjobs.com/en-US/acme/job/123",
    expectedSenderDomain: "myworkday.com",
};
const correctEmail = {
    id: 1,
    receivedAt: after(5),
    from: "Workday <noreply@myworkday.com>",
    subject: "Verify your email to complete your application",
    text: "Your verification code is 482913. Acme — Senior Engineer position.",
};
const olderSameCompany = {
    id: 2,
    receivedAt: before(120), // before session start → must be filtered out
    from: "Workday <noreply@myworkday.com>",
    subject: "Verify your email",
    text: "Your verification code is 111111.",
};
const differentJobTitle = {
    id: 3,
    receivedAt: after(3),
    from: "Workday <noreply@myworkday.com>",
    subject: "Verify your application",
    text: "Your code is 222222 for the Junior Designer role.",
};
describe("Gmail verification email selection", () => {
    it("chooses the correct email after session start and ignores the older same-company email", () => {
        const out = selectVerificationEmail([olderSameCompany, correctEmail], baseCtx);
        expect(out.status).toBe("selected");
        if (out.status === "selected") {
            expect(out.ranked.email.id).toBe(1);
            expect(out.extracted.code).toBe("482913");
            expect(out.extracted.kind).toBe("code");
        }
    });
    it("never selects an email received before session start", () => {
        // Only the older email exists → nothing qualifies.
        const out = selectVerificationEmail([olderSameCompany], baseCtx);
        expect(out.status).toBe("not_found");
    });
    it("prefers the email whose body matches the job title over a different-title email", () => {
        const out = selectVerificationEmail([differentJobTitle, correctEmail], baseCtx);
        expect(out.status).toBe("selected");
        if (out.status === "selected") {
            expect(out.ranked.email.id).toBe(1); // Senior Engineer, not Junior Designer
        }
    });
    it("blocks on an ambiguous pair (two near-identical verification emails)", () => {
        const a = {
            id: 10,
            receivedAt: after(4),
            from: "Workday <noreply@myworkday.com>",
            subject: "Verify your email",
            text: "Your verification code is 100000.",
        };
        const b = {
            id: 11,
            receivedAt: after(4),
            from: "Workday <noreply@myworkday.com>",
            subject: "Verify your email",
            text: "Your verification code is 200000.",
        };
        // Context without a job-title discriminator so the two tie.
        const ctx = { ...baseCtx, jobTitle: undefined };
        const out = selectVerificationEmail([a, b], ctx);
        expect(out.status).toBe("ambiguous");
        if (out.status === "ambiguous") {
            expect(out.candidates.length).toBeGreaterThanOrEqual(2);
        }
    });
    it("extracts a magic link from a link-style verification email", () => {
        const magic = {
            id: 20,
            receivedAt: after(2),
            from: "Workday <noreply@myworkday.com>",
            subject: "Complete your application — confirm your email",
            text: "Click to continue.",
            html: '<a href="https://acme.wd5.myworkdayjobs.com/confirm?token=abc123">Confirm your email</a>',
        };
        const ex = extractVerification(magic);
        expect(ex.kind).toBe("link");
        expect(ex.link).toContain("confirm?token=abc123");
        const out = selectVerificationEmail([magic], baseCtx);
        expect(out.status).toBe("selected");
        if (out.status === "selected")
            expect(out.extracted.kind).toBe("link");
    });
    it("extracts an OTP code from a code-style verification email", () => {
        const otp = {
            id: 21,
            receivedAt: after(1),
            from: "Workday <noreply@myworkday.com>",
            subject: "Your one-time code",
            text: "Your one-time code is 559213. It expires in 10 minutes.",
        };
        const ex = extractVerification(otp);
        expect(ex.kind).toBe("code");
        expect(ex.code).toBe("559213");
    });
    it("ranking drops pre-session emails entirely (hard filter)", () => {
        const ranked = rankEmails([olderSameCompany], baseCtx);
        expect(ranked.length).toBe(0);
    });
});
describe("Gmail redaction (no secrets in logs)", () => {
    it("summary exposes only sender domain, subject, timestamp, confidence — never body/OTP", () => {
        const ranked = rankEmails([correctEmail], baseCtx);
        const summary = summarizeCandidate(ranked[0]);
        expect(summary.senderDomain).toBe("myworkday.com");
        expect(summary.subject).toContain("Verify");
        expect(JSON.stringify(summary)).not.toContain("482913"); // OTP never leaks
        expect(JSON.stringify(summary)).not.toContain("noreply@"); // local-part redacted
    });
    it("redacted log line contains no OTP and no full sender address", () => {
        const ranked = rankEmails([correctEmail], baseCtx);
        const line = redactedLogLine(ranked[0]);
        expect(line).not.toContain("482913");
        expect(line).not.toContain("noreply@myworkday.com");
        expect(line).toContain("myworkday.com");
    });
});
