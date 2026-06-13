/**
 * Task 8 — provider is chosen explicitly from config, ignoring env-presence order.
 */
import { describe, it, expect, afterEach } from "vitest";
import { getActiveCapabilities } from "../client.js";
import { resetModelConfig } from "../config.js";

afterEach(() => {
  delete process.env.LLM_PROVIDER;
  resetModelConfig();
});

describe("getActiveCapabilities — config-driven selection", () => {
  it("returns ollama capabilities when provider=ollama", () => {
    process.env.LLM_PROVIDER = "ollama";
    resetModelConfig();
    expect(getActiveCapabilities().name).toBe("ollama");
    expect(getActiveCapabilities().vision).toBe("native");
  });

  it("returns bedrock capabilities when provider=bedrock", () => {
    process.env.LLM_PROVIDER = "bedrock";
    resetModelConfig();
    expect(getActiveCapabilities().name).toBe("bedrock");
    expect(getActiveCapabilities().vision).toBe("native");
  });

  it("returns nvidia capabilities when provider=nvidia", () => {
    process.env.LLM_PROVIDER = "nvidia";
    resetModelConfig();
    expect(getActiveCapabilities().name).toBe("nvidia");
    expect(getActiveCapabilities().toolCalling).toBe(true);
    // qwen3.5-122b-a10b accepts image input → vision on
    expect(getActiveCapabilities().vision).toBe("native");
  });
});
