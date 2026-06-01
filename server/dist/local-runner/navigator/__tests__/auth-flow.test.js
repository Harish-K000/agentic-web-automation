import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { PasswordStore, generatePassword } from "../password-store.js";
import { handleSignIn, handleSignUp } from "../auth-flow.js";
function layer(over = {}) {
    return {
        url: "https://acme.com/login",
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
// PasswordStore
// ---------------------------------------------------------------------------
describe("PasswordStore", () => {
    let dir;
    beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "pwstore-")); });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
    it("generates a policy-compliant password (upper, lower, digit, symbol)", () => {
        const pw = generatePassword();
        expect(pw).toMatch(/[A-Z]/);
        expect(pw).toMatch(/[a-z]/);
        expect(pw).toMatch(/[0-9]/);
        expect(pw).toMatch(/[^A-Za-z0-9]/);
        expect(pw.length).toBeGreaterThanOrEqual(12);
    });
    it("getOrCreate is idempotent per host and persists across instances", () => {
        const s1 = new PasswordStore(dir);
        const a = s1.getOrCreate("https://jobs.acme.com/signup", "me@x.com");
        const b = s1.getOrCreate("https://jobs.acme.com/other");
        expect(a.password).toBe(b.password); // same host → same credential
        const s2 = new PasswordStore(dir); // fresh instance reads from disk
        const c = s2.get("https://jobs.acme.com/login");
        expect(c?.password).toBe(a.password);
    });
    it("returns undefined for an unknown host", () => {
        const s = new PasswordStore(dir);
        expect(s.get("https://never-seen.com/x")).toBeUndefined();
    });
    it("isolates credentials by host", () => {
        const s = new PasswordStore(dir);
        const a = s.getOrCreate("https://a.com/signup");
        const b = s.getOrCreate("https://b.com/signup");
        expect(a.password).not.toBe(b.password);
        expect(existsSync(join(dir, "a.com.json"))).toBe(true);
        expect(existsSync(join(dir, "b.com.json"))).toBe(true);
    });
});
// ---------------------------------------------------------------------------
// auth-flow
// ---------------------------------------------------------------------------
function makeAuthDeps(over = {}) {
    const toolCalls = [];
    const base = {
        executeTool: async (tool, input) => {
            toolCalls.push({ tool, input });
            return { success: true };
        },
        profile: { credentials: { email: "me@x.com", password: "Secret123!" }, personal: { firstName: "Akash", lastName: "S" } },
        snapshot: async () => layer({ title: "My Information" }), // no verification needed
        sessionStart: new Date(),
        ...over,
    };
    return Object.assign(base, { toolCalls });
}
describe("handleSignIn", () => {
    it("blocks AUTH_REQUIRED when credentials are missing", async () => {
        const deps = makeAuthDeps({ profile: {} });
        const r = await handleSignIn(layer(), deps);
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("AUTH_REQUIRED");
    });
    it("fills credentials and clicks submit when creds are present", async () => {
        const deps = makeAuthDeps();
        const r = await handleSignIn(layer(), deps);
        expect(r.ok).toBe(true);
        const jsCalls = deps.toolCalls.filter((c) => c.tool === "javascript_tool");
        expect(jsCalls.length).toBeGreaterThanOrEqual(2); // fill + submit
        // Never log the password back to the caller.
        expect(r.blocker).toBeUndefined();
    });
});
describe("handleSignUp", () => {
    it("blocks AUTH_REQUIRED when no email in profile", async () => {
        const deps = makeAuthDeps({ profile: {} });
        const r = await handleSignUp(layer({ title: "Create account" }), deps);
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("AUTH_REQUIRED");
    });
    it("fills + submits and completes when no email verification is required", async () => {
        const deps = makeAuthDeps();
        const r = await handleSignUp(layer({ title: "Create account" }), deps);
        expect(r.ok).toBe(true);
        expect(deps.toolCalls.some((c) => c.tool === "javascript_tool")).toBe(true);
    });
    it("uses a generated password when the profile has none", async () => {
        let dir;
        const store = new PasswordStore(undefined); // in-memory
        const deps = makeAuthDeps({
            profile: { personal: { email: "me@x.com", firstName: "A", lastName: "B" } },
            passwordStore: store,
        });
        const r = await handleSignUp(layer({ title: "Create account", url: "https://acme.com/signup" }), deps);
        expect(r.ok).toBe(true);
        expect(store.get("https://acme.com/signup")?.password).toBeTruthy();
        void dir;
    });
    it("blocks EMAIL_CREDENTIALS_REQUIRED when verification is needed but no verifier configured", async () => {
        const deps = makeAuthDeps({
            emailVerifier: undefined,
            snapshot: async () => layer({ title: "Verify your email", fields: [{ ref: "c", label: "Verification code", type: "text", required: true, value: "", selected: [], disabled: false }] }),
        });
        const r = await handleSignUp(layer({ title: "Create account" }), deps);
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("EMAIL_CREDENTIALS_REQUIRED");
    });
    it("consumes an emailed OTP via the verifier and completes", async () => {
        let calls = 0;
        const deps = makeAuthDeps({
            emailVerifier: async () => ({ status: "selected", code: "123456", kind: "code" }),
            // First snapshot needs verification (has a code field), second does not.
            snapshot: async () => {
                calls++;
                return calls === 1
                    ? layer({ title: "Verify your email", fields: [{ ref: "c", label: "Verification code", type: "text", required: true, value: "", selected: [], disabled: false }] })
                    : layer({ title: "My Information" });
            },
        });
        const r = await handleSignUp(layer({ title: "Create account" }), deps);
        expect(r.ok).toBe(true);
    });
});
