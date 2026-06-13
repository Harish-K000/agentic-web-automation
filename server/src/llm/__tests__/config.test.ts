/**
 * Task 5 — property-file model config loader.
 */
import { describe, it, expect } from "vitest";
import { loadModelConfig } from "../config.js";

const TEXT = `
# Model selection
provider=bedrock

bedrock.model=us.anthropic.claude-sonnet-4-6-v1:0
bedrock.region=us-east-1

ollama.baseUrl=http://localhost:11434/v1
ollama.model=qwen3.5:9b

maxTokens=4096
useVision=true
`;

describe("loadModelConfig", () => {
  it("parses provider, model ids, and scalars", () => {
    const cfg = loadModelConfig(TEXT, {});
    expect(cfg.provider).toBe("bedrock");
    expect(cfg.bedrock.model).toBe("us.anthropic.claude-sonnet-4-6-v1:0");
    expect(cfg.bedrock.region).toBe("us-east-1");
    expect(cfg.ollama.baseUrl).toBe("http://localhost:11434/v1");
    expect(cfg.ollama.model).toBe("qwen3.5:9b");
    expect(cfg.maxTokens).toBe(4096);
    expect(cfg.useVision).toBe(true);
  });

  it("lets env vars override file values", () => {
    const cfg = loadModelConfig(TEXT, { BEDROCK_MODEL: "override-model", LLM_PROVIDER: "ollama" });
    expect(cfg.provider).toBe("ollama");
    expect(cfg.bedrock.model).toBe("override-model");
  });

  it("applies defaults when keys are absent", () => {
    const cfg = loadModelConfig("provider=ollama", {});
    expect(cfg.provider).toBe("ollama");
    expect(cfg.ollama.baseUrl).toBe("http://localhost:11434/v1");
    expect(cfg.ollama.model).toBe("qwen3.5:9b");
    expect(cfg.bedrock.region).toBe("us-east-1");
    expect(cfg.maxTokens).toBe(8192);
    expect(cfg.useVision).toBe(true);
  });

  it("throws on an unknown provider", () => {
    expect(() => loadModelConfig("provider=foo", {})).toThrow(/provider/i);
  });

  it("parses the nvidia provider with base url + model and env override", () => {
    const cfg = loadModelConfig(
      "provider=nvidia\nnvidia.baseUrl=https://integrate.api.nvidia.com/v1\nnvidia.model=qwen/qwen3.5-122b-a10b",
      {},
    );
    expect(cfg.provider).toBe("nvidia");
    expect(cfg.nvidia.baseUrl).toBe("https://integrate.api.nvidia.com/v1");
    expect(cfg.nvidia.model).toBe("qwen/qwen3.5-122b-a10b");

    const overridden = loadModelConfig("provider=nvidia", { NVIDIA_MODEL: "meta/llama-3.3-70b" });
    expect(overridden.nvidia.model).toBe("meta/llama-3.3-70b");
  });

  it("applies nvidia defaults when keys are absent", () => {
    const cfg = loadModelConfig("provider=nvidia", {});
    expect(cfg.nvidia.baseUrl).toBe("https://integrate.api.nvidia.com/v1");
    expect(cfg.nvidia.model).toBe("qwen/qwen3.5-122b-a10b");
  });
});
