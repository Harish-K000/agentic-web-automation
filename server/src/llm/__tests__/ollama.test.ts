/**
 * Task 6 — Ollama adapter message conversion.
 * Qwen3.5-9B is multimodal, so image blocks must become OpenAI `image_url`
 * data-URIs (NOT a text placeholder), and tool_use must become `tool_calls`.
 */
import { describe, it, expect } from "vitest";
import { convertMessages, OLLAMA_CAPABILITIES } from "../ollama.js";
import type { Message } from "../client.js";

describe("ollama convertMessages", () => {
  it("emits an image_url data-URI for image content blocks", () => {
    const messages: Message[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "look at this" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        ],
      },
    ];
    const out = convertMessages([], messages);
    const user = out.find((m: any) => m.role === "user");
    expect(Array.isArray(user.content)).toBe(true);
    const img = user.content.find((p: any) => p.type === "image_url");
    expect(img).toBeTruthy();
    expect(img.image_url.url).toBe("data:image/png;base64,AAAA");
    expect(user.content.some((p: any) => p.type === "text" && p.text === "look at this")).toBe(true);
  });

  it("converts assistant tool_use into tool_calls", () => {
    const messages: Message[] = [
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "fill", input: { id: 7, value: "x" } }],
      },
    ];
    const out = convertMessages([], messages);
    const asst = out.find((m: any) => m.role === "assistant");
    expect(asst.tool_calls[0].function.name).toBe("fill");
    expect(JSON.parse(asst.tool_calls[0].function.arguments)).toEqual({ id: 7, value: "x" });
  });

  it("reports native vision", () => {
    expect(OLLAMA_CAPABILITIES.vision).toBe("native");
    expect(OLLAMA_CAPABILITIES.toolCalling).toBe(true);
  });
});
