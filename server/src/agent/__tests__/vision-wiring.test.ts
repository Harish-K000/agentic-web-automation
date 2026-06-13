/**
 * Task 11 — vision wiring helpers (pure; no browser).
 */
import { describe, it, expect } from "vitest";
import { visionEnabled, buildPerceptionContent, compactImages } from "../prompts.js";
import type { Message } from "../../llm/client.js";

describe("visionEnabled", () => {
  it("on only when not disabled AND provider vision is native", () => {
    expect(visionEnabled(undefined, "native")).toBe(true);
    expect(visionEnabled(true, "native")).toBe(true);
    expect(visionEnabled(false, "native")).toBe(false);
    expect(visionEnabled(true, "placeholder")).toBe(false);
    expect(visionEnabled(undefined, "none")).toBe(false);
  });
});

describe("buildPerceptionContent", () => {
  it("returns plain text when there is no image", () => {
    expect(buildPerceptionContent("snapshot", null)).toBe("snapshot");
  });

  it("returns text + image blocks when an image is present", () => {
    const out = buildPerceptionContent("snapshot", {
      data: "AAAA",
      mediaType: "image/png",
      width: 10,
      height: 10,
    });
    expect(Array.isArray(out)).toBe(true);
    const arr = out as any[];
    expect(arr[0]).toEqual({ type: "text", text: "snapshot" });
    expect(arr[1].type).toBe("image");
    expect(arr[1].source.data).toBe("AAAA");
  });
});

describe("compactImages", () => {
  const withImg = (n: number): Message => ({
    role: "user",
    content: [
      { type: "text", text: `step ${n}` },
      { type: "image", source: { type: "base64", media_type: "image/png", data: `d${n}` } },
    ],
  });
  const hasImage = (m: Message) =>
    Array.isArray(m.content) && m.content.some((b: any) => b.type === "image");

  it("keeps only the last N image turns, stubs the rest", () => {
    const out = compactImages([withImg(1), withImg(2), withImg(3), withImg(4)], 2);
    expect(hasImage(out[0])).toBe(false);
    expect(hasImage(out[1])).toBe(false);
    expect(hasImage(out[2])).toBe(true);
    expect(hasImage(out[3])).toBe(true);
    expect(JSON.stringify(out[0])).toContain("screenshot omitted");
  });
});
