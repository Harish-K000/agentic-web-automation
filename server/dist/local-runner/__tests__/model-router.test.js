import { describe, expect, it } from "vitest";
import { resolveRouting, supportsVisionForModel } from "../model-router.js";
describe("local-runner model routing", () => {
    it("defaults text roles to Qwen3 Next and vision to Qwen3 VL", () => {
        const r = resolveRouting(undefined, {});
        expect(r.textModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.discoveryModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.repairModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.somTextModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.somVisionModel).toBe("qwen.qwen3-vl-235b-a22b");
    });
    it("defaults navigator to text Qwen and navigator vision to Qwen3 VL", () => {
        const r = resolveRouting(undefined, {});
        expect(r.navigatorModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.navigatorVisionModel).toBe("qwen.qwen3-vl-235b-a22b");
    });
    it("honors navigator role-specific env overrides", () => {
        const r = resolveRouting(undefined, {
            LOCAL_RUNNER_NAVIGATOR_MODEL: "custom-text",
            LOCAL_RUNNER_NAVIGATOR_VISION_MODEL: "custom-vision",
        });
        expect(r.navigatorModel).toBe("custom-text");
        expect(r.navigatorVisionModel).toBe("custom-vision");
    });
    it("does not let a text-only --model override the navigator vision role", () => {
        // A global text-only --model must NOT hijack vision roles.
        const r = resolveRouting("qwen.qwen3-next-80b-a3b", {});
        expect(r.navigatorModel).toBe("qwen.qwen3-next-80b-a3b");
        expect(r.navigatorVisionModel).toBe("qwen.qwen3-vl-235b-a22b");
    });
    it("does not route text-only Qwen models to vision", () => {
        expect(supportsVisionForModel("qwen.qwen3-coder-next")).toBe(false);
        expect(supportsVisionForModel("qwen.qwen3-next-80b-a3b")).toBe(false);
        expect(supportsVisionForModel("qwen.qwen3-vl-235b-a22b")).toBe(true);
    });
});
