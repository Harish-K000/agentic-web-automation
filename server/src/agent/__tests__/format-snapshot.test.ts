/**
 * Tasks 3 & 4 — formatSnapshot change-markers and size-cap.
 * Pure unit tests over hand-built Snapshot objects (no browser).
 */
import { describe, it, expect } from "vitest";
import { formatSnapshot, type PrevState } from "../prompts.js";
import type { Snapshot, SnapshotElement } from "../../perception/snapshot.js";

function el(p: Partial<SnapshotElement> & { id: number }): SnapshotElement {
  return {
    id: p.id,
    role: p.role ?? "textbox",
    label: p.label ?? `Field ${p.id}`,
    tag: p.tag ?? "input",
    inputType: p.inputType ?? "text",
    value: p.value ?? "",
    required: p.required ?? false,
    disabled: p.disabled ?? false,
    checked: p.checked,
    invalid: p.invalid ?? false,
    occluded: p.occluded,
    automationId: p.automationId,
    bounds: p.bounds ?? { x: 0, y: 0, width: 10, height: 10 },
    frameId: p.frameId ?? "f0",
  };
}

function snap(elements: SnapshotElement[], messages: string[] = []): Snapshot {
  return { url: "https://x.test/apply", title: "Apply", elements, messages };
}

describe("formatSnapshot — change markers", () => {
  it("marks changed value, new id, and occluded; leaves unchanged unmarked", () => {
    const prev: PrevState = new Map([
      [1, { value: "", disabled: false, checked: undefined, role: "textbox", label: "First" }],
      [2, { value: "old", disabled: false, checked: undefined, role: "textbox", label: "Second" }],
    ]);
    const out = formatSnapshot(
      snap([
        el({ id: 1, label: "First", value: "" }),                 // unchanged
        el({ id: 2, label: "Second", value: "new" }),             // changed value
        el({ id: 3, label: "Third", value: "" }),                 // new id
        el({ id: 4, label: "Fourth", value: "", occluded: true }),// occluded
      ]),
      prev,
    );
    const line = (id: number) => out.split("\n").find((l) => l.startsWith(`[${id}]`))!;
    expect(line(1)).not.toMatch(/\(changed\)|\(new\)/);
    expect(line(2)).toContain("(changed)");
    expect(line(3)).toContain("(new)");
    expect(line(4)).toContain("(occluded)");
  });

  it("emits no markers when prev is omitted", () => {
    const out = formatSnapshot(snap([el({ id: 1, value: "x" })]));
    expect(out).not.toContain("(changed)");
    expect(out).not.toContain("(new)");
  });
});

describe("formatSnapshot — input type", () => {
  it("emits type for a file input so the LLM uses upload_file, not click", () => {
    const out = formatSnapshot(snap([el({ id: 7, role: "button", label: "Upload Resume", inputType: "file" })]));
    const line = out.split("\n").find((l) => l.startsWith("[7]"))!;
    expect(line).toContain('type="file"');
  });

  it("does not clutter plain text inputs with a type", () => {
    const out = formatSnapshot(snap([el({ id: 8, label: "Name", inputType: "text" })]));
    const line = out.split("\n").find((l) => l.startsWith("[8]"))!;
    expect(line).not.toContain("type=");
  });
});

describe("formatSnapshot — page messages", () => {
  it("renders alert/validation messages above the element list", () => {
    const out = formatSnapshot(
      snap([el({ id: 1, label: "Email", required: true, invalid: true })], [
        "Please correct the errors below.",
        "Email is required.",
      ]),
    );
    expect(out).toContain("Page messages (alerts / validation):");
    expect(out).toContain("! Please correct the errors below.");
    expect(out).toContain("! Email is required.");
    // messages come before the element list
    expect(out.indexOf("Page messages")).toBeLessThan(out.indexOf("Page elements:"));
  });

  it("omits the messages section when there are none", () => {
    const out = formatSnapshot(snap([el({ id: 1 })]));
    expect(out).not.toContain("Page messages");
  });

  it("keeps messages visible even on a size-capped large page", () => {
    const elements: SnapshotElement[] = [];
    for (let i = 1; i <= 90; i++) elements.push(el({ id: i, value: `v${i}` }));
    const out = formatSnapshot(snap(elements, ["Application could not be submitted."]));
    expect(out).toContain("! Application could not be submitted.");
  });
});

describe("formatSnapshot — size cap", () => {
  it("collapses filled-stable fields above the threshold, keeps actionable ones", () => {
    const elements: SnapshotElement[] = [];
    // 80 filled, stable, valid, optional text fields → should collapse
    for (let i = 1; i <= 80; i++) {
      elements.push(el({ id: i, label: `Filled ${i}`, value: `v${i}` }));
    }
    // 5 empty required fields → must render
    for (let i = 81; i <= 85; i++) {
      elements.push(el({ id: i, label: `Required ${i}`, required: true, value: "" }));
    }
    // 2 invalid fields → must render
    for (let i = 86; i <= 87; i++) {
      elements.push(el({ id: i, label: `Invalid ${i}`, value: "x", invalid: true }));
    }
    // 3 buttons → must render
    for (let i = 88; i <= 90; i++) {
      elements.push(el({ id: i, role: "button", tag: "button", label: `Btn ${i}` }));
    }

    const out = formatSnapshot(snap(elements));
    // a collapse summary line exists, listing at most 10 names
    const summary = out.split("\n").find((l) => l.includes("filled fields hidden"));
    expect(summary, "expected a collapse summary line").toBeTruthy();
    const names = summary!.split(":")[1]?.split(",").filter((s) => /Filled/.test(s)) ?? [];
    expect(names.length).toBeLessThanOrEqual(10);

    // collapsed fields are NOT individually rendered
    expect(out).not.toMatch(/^\[1\] /m);
    // actionable elements ARE rendered
    expect(out).toMatch(/^\[81\] /m); // required
    expect(out).toMatch(/^\[86\] /m); // invalid
    expect(out).toMatch(/^\[88\] /m); // button
  });

  it("hard-caps rendered lines and never drops controls", () => {
    const elements: SnapshotElement[] = [];
    for (let i = 1; i <= 5; i++) {
      elements.push(el({ id: i, role: "button", tag: "button", label: `Btn ${i}` }));
    }
    // 125 empty optional fields (lowest priority) → some get truncated past the cap
    for (let i = 6; i <= 130; i++) {
      elements.push(el({ id: i, label: `Empty ${i}`, value: "" }));
    }

    const out = formatSnapshot(snap(elements));
    const rendered = out.split("\n").filter((l) => /^\[\d+\] /.test(l));
    expect(rendered.length).toBeLessThanOrEqual(120);
    expect(out).toContain("more elements hidden (size cap)");
    // all 5 controls survive
    for (let i = 1; i <= 5; i++) {
      expect(out).toMatch(new RegExp(`^\\[${i}\\] `, "m"));
    }
  });
});
