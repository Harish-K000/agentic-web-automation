/**
 * Layer 9 — the system prompt told the model "call done() to advance to the
 * next page", but done() ends the run (status:"complete") and clicks nothing.
 * The model would call done() instead of clicking the advance control, freezing
 * the application on one section while the caller believes it finished. The
 * prompt and the done tool description must describe the real contract: click an
 * advance control to move between sections; done() means the whole task is done.
 */
import { describe, it, expect } from "vitest";
import { buildSystemPrompt } from "../prompts.js";
import { AGENT_TOOLS } from "../tools.js";

const promptText = () => buildSystemPrompt().map((b) => b.text).join("\n");
const doneTool = () => AGENT_TOOLS.find((t) => t.name === "done") as { description: string } | undefined;

describe("done() vs advance contract", () => {
  it("does not tell the model that done() advances to the next page", () => {
    expect(promptText()).not.toMatch(/done\(\)[^.\n]*advance/i);
  });

  it("instructs clicking an advance control to move between sections", () => {
    expect(promptText()).toMatch(/click[^.\n]*\b(next|continue|save and continue)\b/i);
  });

  it("describes done() as final completion, not a page advance", () => {
    const desc = doneTool()?.description ?? "";
    expect(desc).toMatch(/complete|finished|nothing (?:more|left)/i);
    expect(desc).not.toMatch(/fresh snapshot to confirm/i);
  });
});
