/**
 * Task C — Workday intent routing.
 *
 *   - phoneCountryCode: try the Playwright widget resolver (network-backed)
 *     first, fall back to the legacy virtual-list selectPhoneCode() only when
 *     the resolver signals NO_NETWORK_CANDIDATES (returns null).
 *   - howDidYouHear: bias to hierarchical_select for Workday BEFORE generic
 *     classification, so a closed source dropdown is not misread as flat/text.
 *   - degree: evidence-based (flat-or-remote) via the generic widget dispatcher
 *     rather than a hard-coded search prompt.
 */

import { describe, it, expect, vi } from "vitest";
import { planFieldAction, executeFieldAction } from "../orchestrator.js";
import { biasedWidgetType } from "../../local-runner/widget-resolver.js";
import type { FieldNode } from "../types.js";

function field(label: string, type = "button"): FieldNode {
  return { ref: "ref-1", label, type } as unknown as FieldNode;
}

describe("Task C — howDidYouHear hierarchical bias", () => {
  it("biases Workday howDidYouHear to hierarchical_select", () => {
    expect(biasedWidgetType("workday", "howDidYouHear", undefined)).toBe("hierarchical_select");
  });

  it("does not bias other Workday intents", () => {
    expect(biasedWidgetType("workday", "school", undefined)).toBeUndefined();
  });

  it("does not bias non-Workday platforms", () => {
    expect(biasedWidgetType("greenhouse", "howDidYouHear", undefined)).toBeUndefined();
  });

  it("respects a cached widgetType over the bias", () => {
    expect(biasedWidgetType("workday", "howDidYouHear", "flat_select")).toBe("flat_select");
  });
});

describe("Task C — degree routing", () => {
  it("routes degree to evidence-based SelectOption (not a hard-coded search prompt)", () => {
    const action = planFieldAction(field("Degree"), { degree: "Bachelor's Degree" }, "workday");
    expect(action?.type).toBe("SelectOption");
  });

  it("still routes school/fieldOfStudy to SearchPromptAndSelect", () => {
    const school = planFieldAction(field("School or University"), { school: "University at Buffalo" }, "workday");
    expect(school?.type).toBe("SearchPromptAndSelect");
    const fos = planFieldAction(field("Field of Study"), { fieldOfStudy: "Computer Science" }, "workday");
    expect(fos?.type).toBe("SearchPromptAndSelect");
  });
});

describe("Task C — phoneCountryCode routing", () => {
  const phoneField = () => field("Country / Territory Phone Code", "prompt");

  it("tries the widget resolver first and does not call the legacy path on success", async () => {
    const executeTool = vi.fn().mockResolvedValue({ ok: true });
    const resolveWidget = vi.fn().mockResolvedValue({ ok: true, selectedText: "United States of America (+1)" });
    const widgetResolver = { resolveSearchPrompt: vi.fn(), resolveWidget } as any;

    const result = await executeFieldAction(
      { type: "SelectOption", fieldLabel: "Country / Territory Phone Code", value: "United States of America (+1)" } as any,
      phoneField(),
      executeTool,
      "workday",
      widgetResolver
    );

    expect(result.ok).toBe(true);
    expect(resolveWidget).toHaveBeenCalledWith(
      expect.objectContaining({ intent: "phoneCountryCode", platform: "workday" })
    );
    // Legacy virtual-list selectPhoneCode() drives executeTool — must not run.
    expect(executeTool).not.toHaveBeenCalled();
  });

  it("falls back to the legacy virtual-list path when the resolver returns null", async () => {
    const executeTool = vi.fn().mockResolvedValue({ ok: true, value: "x" });
    const resolveWidget = vi.fn().mockResolvedValue(null); // NO_NETWORK_CANDIDATES
    const widgetResolver = { resolveSearchPrompt: vi.fn(), resolveWidget } as any;

    await executeFieldAction(
      { type: "SelectOption", fieldLabel: "Country / Territory Phone Code", value: "United States of America (+1)" } as any,
      phoneField(),
      executeTool,
      "workday",
      widgetResolver
    );

    expect(resolveWidget).toHaveBeenCalled();
    expect(executeTool).toHaveBeenCalled(); // legacy selectPhoneCode ran
  });
});
