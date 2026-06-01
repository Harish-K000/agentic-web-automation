import { describe, it, expect } from "vitest";
import { captchaGate } from "../captcha-gate.js";
function layer(over = {}) {
    return {
        url: "https://acme.com/apply",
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
const captchaLayer = layer({ title: "Verify", rawDom: "Please complete the reCAPTCHA to continue" });
const clearedLayer = layer({ title: "My Information", rawDom: "First name" });
describe("captchaGate", () => {
    it("resolves ok once the CAPTCHA signal clears", async () => {
        let polls = 0;
        const r = await captchaGate(captchaLayer, {
            snapshot: async () => {
                polls++;
                return polls >= 2 ? clearedLayer : captchaLayer;
            },
            pollMs: 5,
            timeoutMs: 1000,
        });
        expect(r.ok).toBe(true);
        expect(polls).toBeGreaterThanOrEqual(2);
    });
    it("blocks USER_INPUT_REQUIRED when the CAPTCHA persists past the timeout", async () => {
        const r = await captchaGate(captchaLayer, {
            snapshot: async () => captchaLayer, // never clears
            pollMs: 5,
            timeoutMs: 30,
        });
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("USER_INPUT_REQUIRED");
    });
    it("aborts cleanly when the signal is aborted", async () => {
        const ac = new AbortController();
        ac.abort();
        const r = await captchaGate(captchaLayer, {
            snapshot: async () => captchaLayer,
            pollMs: 5,
            timeoutMs: 1000,
            signal: ac.signal,
        });
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("USER_INPUT_REQUIRED");
    });
    it("emits captcha_wait and captcha_cleared events", async () => {
        const events = [];
        let polls = 0;
        await captchaGate(captchaLayer, {
            snapshot: async () => (++polls >= 1 ? clearedLayer : captchaLayer),
            onEvent: (phase) => events.push(phase),
            pollMs: 5,
            timeoutMs: 1000,
        });
        expect(events).toContain("autopilot:captcha_wait");
        expect(events).toContain("autopilot:captcha_cleared");
    });
});
