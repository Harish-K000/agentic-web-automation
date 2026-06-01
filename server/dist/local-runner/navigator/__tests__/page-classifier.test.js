import { describe, it, expect } from "vitest";
import { classifyPageDom, classifyPage } from "../page-classifier.js";
// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function field(label, over = {}) {
    return { ref: "r", label, type: "text", required: false, value: "", selected: [], disabled: false, ...over };
}
function button(label, over = {}) {
    return { ref: "b", label, ...over };
}
function layer(over = {}) {
    return {
        url: "https://example.com",
        title: "",
        fingerprint: "fp",
        platform: "generic",
        hasOverlay: false,
        fields: [],
        buttons: [],
        requiredMissing: 0,
        requiredFilled: 0,
        ...over,
    };
}
// ---------------------------------------------------------------------------
// classifyPageDom — one fixture per page type
// ---------------------------------------------------------------------------
describe("classifyPageDom", () => {
    it("detects CAPTCHA above everything else", () => {
        const r = classifyPageDom(layer({
            title: "Sign in",
            rawDom: "Please verify you're human with the reCAPTCHA below",
            fields: [field("Email"), field("Password", { type: "password" })],
        }));
        expect(r.type).toBe("captcha");
        expect(r.confidence).toBeGreaterThanOrEqual(0.9);
    });
    it("detects a GitHub job repo", () => {
        const r = classifyPageDom(layer({
            url: "https://github.com/SimplifyJobs/New-Grad-Positions",
            title: "New Grad Positions",
        }));
        expect(r.type).toBe("github-job-repo");
    });
    it("detects an aggregator listing host", () => {
        expect(classifyPageDom(layer({ url: "https://jobright.ai/jobs/123" })).type).toBe("aggregator-listing");
        expect(classifyPageDom(layer({ url: "https://app.simplify.jobs/p/abc" })).type).toBe("aggregator-listing");
    });
    it("detects a confirmation page", () => {
        const r = classifyPageDom(layer({ title: "Application submitted", rawDom: "Thank you for applying" }));
        expect(r.type).toBe("confirmation");
    });
    it("detects a signup page via confirm-password", () => {
        const r = classifyPageDom(layer({
            title: "Create account",
            fields: [field("Email"), field("Password", { type: "password" }), field("Confirm Password", { type: "password" })],
            buttons: [button("Create Account")],
        }));
        expect(r.type).toBe("signup");
        expect(r.confidence).toBeGreaterThanOrEqual(0.8);
    });
    it("detects a signup page via create-account verb without sign-in verb", () => {
        const r = classifyPageDom(layer({
            title: "Get started",
            fields: [field("Email"), field("Password", { type: "password" })],
            buttons: [button("Sign up")],
        }));
        expect(r.type).toBe("signup");
    });
    it("detects a login page (single password + sign-in verb)", () => {
        const r = classifyPageDom(layer({
            title: "Sign in",
            fields: [field("Email"), field("Password", { type: "password" })],
            buttons: [button("Sign In")],
        }));
        expect(r.type).toBe("login");
    });
    it("detects an ATS form by known platform", () => {
        const r = classifyPageDom(layer({
            url: "https://guardianlife.wd5.myworkdayjobs.com/job/apply",
            title: "My Information",
            fields: [field("First Name", { required: true })],
            requiredMissing: 1,
        }));
        expect(r.type).toBe("ats-form");
        expect(r.reason).toMatch(/workday/);
    });
    it("detects an ATS form by field count on a generic host", () => {
        const r = classifyPageDom(layer({
            url: "https://careers.acme.com/apply",
            title: "Apply",
            fields: [field("First Name", { required: true }), field("Last Name", { required: true }), field("Email", { required: true })],
            requiredMissing: 3,
        }));
        expect(r.type).toBe("ats-form");
    });
    it("returns unknown with low confidence when no signal matches", () => {
        const r = classifyPageDom(layer({ url: "https://acme.com/about", title: "About us" }));
        expect(r.type).toBe("unknown");
        expect(r.confidence).toBeLessThan(0.6);
    });
    it("ranks CAPTCHA over an auth gate when both present", () => {
        const r = classifyPageDom(layer({
            title: "Sign in",
            fields: [field("Email"), field("Password", { type: "password" })],
            buttons: [button("Sign In")],
            rawDom: "hcaptcha challenge",
        }));
        expect(r.type).toBe("captcha");
    });
});
// ---------------------------------------------------------------------------
// classifyPage — vision fallback behavior
// ---------------------------------------------------------------------------
describe("classifyPage (hybrid)", () => {
    const visionModel = "qwen.qwen3-vl-235b-a22b";
    it("returns the DOM result directly when DOM confidence is high (no vision call)", async () => {
        let called = false;
        const deps = {
            visionModel,
            callLLM: async () => { called = true; return { content: [{ type: "text", text: "ats-form" }] }; },
            screenshot: async () => "BASE64",
        };
        const r = await classifyPage(layer({ url: "https://x.wd5.myworkdayjobs.com/apply", title: "My Information" }), deps);
        expect(r.usedVision).toBe(false);
        expect(called).toBe(false);
    });
    it("consults vision on low DOM confidence and adopts its label", async () => {
        const deps = {
            visionModel,
            callLLM: async () => ({ content: [{ type: "text", text: "aggregator-listing" }] }),
            screenshot: async () => "BASE64",
        };
        const r = await classifyPage(layer({ url: "https://acme.com/x", title: "Mystery" }), deps);
        expect(r.usedVision).toBe(true);
        expect(r.type).toBe("aggregator-listing");
    });
    it("falls back to the DOM result when the vision model is text-only", async () => {
        let called = false;
        const deps = {
            visionModel: "qwen.qwen3-next-80b-a3b", // text-only
            callLLM: async () => { called = true; return { content: [{ type: "text", text: "login" }] }; },
            screenshot: async () => "BASE64",
        };
        const r = await classifyPage(layer({ url: "https://acme.com/x", title: "Mystery" }), deps);
        expect(called).toBe(false);
        expect(r.usedVision).toBe(false);
        expect(r.type).toBe("unknown");
    });
    it("falls back to the DOM result when no screenshot is available", async () => {
        const deps = {
            visionModel,
            callLLM: async () => ({ content: [{ type: "text", text: "login" }] }),
            screenshot: async () => undefined,
        };
        const r = await classifyPage(layer({ url: "https://acme.com/x", title: "Mystery" }), deps);
        expect(r.usedVision).toBe(false);
        expect(r.type).toBe("unknown");
    });
});
