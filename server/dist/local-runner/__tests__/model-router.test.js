import { describe, expect, it } from "vitest";
import { resolveRouting, supportsVisionForModel } from "../model-router.js";
describe("local-runner model routing", () => {
    it("defaults text roles to Qwen3 Coder Next and vision to Qwen3 VL", () => {
        const r = resolveRouting(undefined, {});
        expect(r.textModel).toBe("qwen.qwen3-coder-next");
        expect(r.discoveryModel).toBe("qwen.qwen3-coder-next");
        expect(r.repairModel).toBe("qwen.qwen3-coder-next");
        expect(r.somTextModel).toBe("qwen.qwen3-coder-next");
        expect(r.somVisionModel).toBe("qwen.qwen3-vl-235b-a22b");
    });
    it("does not route text-only Qwen models to vision", () => {
        expect(supportsVisionForModel("qwen.qwen3-coder-next")).toBe(false);
        expect(supportsVisionForModel("qwen.qwen3-next-80b-a3b")).toBe(false);
        expect(supportsVisionForModel("qwen.qwen3-vl-235b-a22b")).toBe(true);
    });
});
