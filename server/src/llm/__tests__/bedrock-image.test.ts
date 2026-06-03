/**
 * Task 7 — Bedrock must send screenshots as Converse image blocks (native vision),
 * not the old "[screenshot omitted]" placeholder.
 */
import { describe, it, expect } from "vitest";
import { convertMessages, BEDROCK_CAPABILITIES } from "../bedrock.js";
import type { Message } from "../client.js";

describe("bedrock convertMessages — images", () => {
  it("emits a Converse image block (base64 bytes) for a user image", () => {
    const messages: Message[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "page" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        ],
      },
    ];
    const out = convertMessages(messages, "base64");
    const user = out.find((m: any) => m.role === "user");
    const imgBlock = user.content.find((c: any) => c.image);
    expect(imgBlock).toBeTruthy();
    expect(imgBlock.image.format).toBe("png");
    expect(imgBlock.image.source.bytes).toBe("AAAA");
    // no placeholder text leaked
    expect(JSON.stringify(out)).not.toContain("screenshot omitted");
  });

  it("emits an image block inside tool_result content", () => {
    const messages: Message[] = [
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: [
              { type: "text", text: "done" },
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } },
            ],
          },
        ],
      },
    ];
    const out = convertMessages(messages, "base64");
    const toolMsg = out.find((m: any) => m.role === "user");
    const tr = toolMsg.content.find((c: any) => c.toolResult);
    const img = tr.toolResult.content.find((c: any) => c.image);
    expect(img.image.format).toBe("jpeg");
    expect(img.image.source.bytes).toBe("BBBB");
  });

  it("reports native vision", () => {
    expect(BEDROCK_CAPABILITIES.vision).toBe("native");
  });
});
