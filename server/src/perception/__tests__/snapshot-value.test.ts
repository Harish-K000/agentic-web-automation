/**
 * Flaw 5 — value source selection.
 *
 * The live DOM `value` property is authoritative when the element HAS one, even
 * when it is the empty string (a field cleared after a selection). The stale AX
 * `value` may lag because AX updates are async, so we only fall back to it when
 * the element has no `value` property at all (e.g. a custom widget div).
 *
 * Uses a mock CDP so the "AX value disagrees with DOM value" race is
 * deterministic — it cannot be forced reliably in a real browser.
 */
import { describe, it, expect } from "vitest";
import { captureSnapshot } from "../snapshot.js";
import type { CdpLike } from "../../browser/cdp.js";

interface EnrichOverrides {
  value: string;
  hasValueProp: boolean;
}

/** Build a mock CDP that returns one textbox AX node with a stale AX value. */
function mockCdp(enrich: EnrichOverrides): CdpLike {
  const axNode = {
    nodeId: "1",
    backendDOMNodeId: 1,
    role: { value: "textbox" },
    name: { value: "Cleared Field" },
    value: { value: "STALE" },
    ignored: false,
    properties: [],
  };
  return {
    async send<T = any>(method: string): Promise<T> {
      switch (method) {
        case "Page.getFrameTree":
          return { frameTree: { frame: { id: "main" } } } as T;
        case "Accessibility.getFullAXTree":
          return { nodes: [axNode] } as T;
        case "DOM.resolveNode":
          return { object: { objectId: "obj-1" } } as T;
        case "Runtime.callFunctionOn":
          return {
            result: {
              value: {
                tag: "input",
                type: "text",
                automationId: "",
                value: enrich.value,
                hasValueProp: enrich.hasValueProp,
                bounds: { x: 0, y: 0, width: 100, height: 20 },
                visible: true,
                occluded: false,
                modalBlocked: false,
              },
            },
          } as T;
        case "Runtime.releaseObject":
          return {} as T;
        case "Runtime.evaluate":
          return { result: { value: "" } } as T;
        default:
          return {} as T;
      }
    },
  };
}

describe("captureSnapshot — value source", () => {
  it("trusts an empty live value over a stale AX value when the element has a value prop", async () => {
    const snap = await captureSnapshot(mockCdp({ value: "", hasValueProp: true }));
    const el = snap.elements.find((e) => e.label === "Cleared Field");
    expect(el).toBeTruthy();
    expect(el!.value).toBe("");
  });

  it("falls back to the AX value when the element has no value prop", async () => {
    const snap = await captureSnapshot(mockCdp({ value: "", hasValueProp: false }));
    const el = snap.elements.find((e) => e.label === "Cleared Field");
    expect(el).toBeTruthy();
    expect(el!.value).toBe("STALE");
  });
});
