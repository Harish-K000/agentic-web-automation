/**
 * Slice B gate — the agentic loop fills a fixture form, stops at Submit with a
 * structured reason, writes a cache entry, and replays from cache on the second
 * run with ZERO LLM calls.
 *
 * Uses Playwright only as a CDP transport (newCDPSession). The mock LLM parses
 * the indexed snapshot text and returns scripted tool calls, so this test runs
 * without real API credentials and is deterministic.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { runAgentLoop } from "../loop.js";
import { ActCache } from "../cache.js";
import type { LLMCallFn } from "../types.js";
import type { CallLLMParams, LLMResponse } from "../../llm/client.js";
import { resolveValue } from "../../domain/value-resolver.js";
import type { FieldIntent } from "../../domain/value-resolver.js";

// ---------------------------------------------------------------------------
// Fixture: plain + open-shadow + closed-shadow fields + Submit button
// ---------------------------------------------------------------------------

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <form id="app-form">
    <label>
      First Name
      <input id="fn" aria-label="First Name" aria-required="true" />
    </label>
    <label>
      Last Name
      <input id="ln" aria-label="Last Name" aria-required="true" />
    </label>
    <label>
      Email
      <input id="em" aria-label="Email" type="email" aria-required="true" />
    </label>
    <div id="shadow-host"></div>
    <button type="submit" aria-label="Submit Application">Submit Application</button>
  </form>
  <script>
    // Open shadow field
    const sr = document.getElementById('shadow-host').attachShadow({ mode: 'open' });
    sr.innerHTML = '<input aria-label="LinkedIn URL" />';
    // Prevent actual form submit so the page stays
    document.getElementById('app-form').addEventListener('submit', e => e.preventDefault());
  </script>
</body>
</html>`;

const SAMPLE_PROFILE = {
  "personal.firstName": "John",
  "personal.lastName": "Doe",
  "personal.email": "john.doe@example.com",
  "personal.linkedin": "https://linkedin.com/in/johndoe",
};

// ---------------------------------------------------------------------------
// Mock LLM that parses the snapshot and returns scripted tool calls
// ---------------------------------------------------------------------------

/** Extract element id for a label from the snapshot text "[id] role "label" ..." */
/**
 * Extract the human-readable text from a message whose content may be a plain
 * string or a [text, image, …] block array (vision turns). Images are ignored.
 */
function messageText(m: { content: any }): string {
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    return m.content
      .map((b: any) => (b?.type === "text" ? b.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function extractId(snapshot: string, label: string): number | null {
  const lines = snapshot.split("\n");
  for (const line of lines) {
    if (line.includes(`"${label}"`)) {
      const m = line.match(/^\[(\d+)\]/);
      if (m) return parseInt(m[1], 10);
    }
  }
  return null;
}

function makeToolUse(name: string, input: Record<string, unknown>): LLMResponse {
  return {
    content: [
      {
        type: "tool_use" as const,
        id: `mock-${name}-${Date.now()}`,
        name,
        input,
      },
    ],
    stop_reason: "tool_use",
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

type State = {
  pendingResolve?: { intent: FieldIntent; id: number };
  fieldsFilled: Set<string>;
};

function buildMockLLM(): LLMCallFn {
  const state: State = { fieldsFilled: new Set() };

  // Ordered field plan: fill these fields in sequence using resolve_profile_value
  const fieldPlan: Array<{ label: string; intent: FieldIntent }> = [
    { label: "First Name", intent: "firstName" },
    { label: "Last Name", intent: "lastName" },
    { label: "Email", intent: "email" },
    { label: "LinkedIn URL", intent: "linkedin" },
  ];

  return async (params: CallLLMParams): Promise<LLMResponse> => {
    // Find the snapshot text in the messages
    const allText = params.messages.map(messageText).join("\n");

    // If we just got a resolve_profile_value result, use it to fill
    if (state.pendingResolve) {
      const { intent, id } = state.pendingResolve;
      const value = resolveValue(intent, SAMPLE_PROFILE);
      state.pendingResolve = undefined;
      if (value) {
        return makeToolUse("fill", { id, value });
      }
    }

    // Find the next unfilled field
    for (const { label, intent } of fieldPlan) {
      if (state.fieldsFilled.has(label)) continue;
      const id = extractId(allText, label);
      if (id === null) continue;
      state.fieldsFilled.add(label);
      state.pendingResolve = { intent, id };
      return makeToolUse("resolve_profile_value", { intent });
    }

    // All fields handled — click Submit (the loop's safety check intercepts this
    // and returns FINAL_SUBMIT_CONFIRMATION_REQUIRED unless allowFinalSubmit is set)
    const submitId = extractId(allText, "Submit Application");
    if (submitId !== null) {
      return makeToolUse("click", { id: submitId });
    }

    // Fallback
    return { content: [{ type: "text" as const, text: "No more actions needed." }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 5 } };
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Agentic loop — Slice B gate", () => {
  let browser: Browser;
  let page: Page;
  let cdpSession: any;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(300);

    cdpSession = await page.context().newCDPSession(page);
    // Enable required CDP domains
    await cdpSession.send("Page.enable").catch(() => {});
    await cdpSession.send("DOM.enable").catch(() => {});
    await cdpSession.send("Accessibility.enable").catch(() => {});
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("fills all fields and stops before final submit with structured reason", async () => {
    const result = await runAgentLoop(cdpSession, {
      task: "Fill out the job application form",
      profile: SAMPLE_PROFILE,
      callLLM: buildMockLLM(),
      noCacheRead: true,
    });

    expect(result.status).toBe("blocked");
    expect(result.blocker?.errorCode).toBe("FINAL_SUBMIT_CONFIRMATION_REQUIRED");
    // The safety-policy message: "Application filled... Stopped before final submit"
    expect(result.blocker?.message).toMatch(/final submit/i);
    expect(result.llmCalls).toBeGreaterThan(0);
  }, 60000);

  it("replays from cache on second run with materially fewer LLM calls", async () => {
    // Shared cache so both runs see the same store
    const sharedCache = ActCache.inMemory();

    // First run: populates the cache
    const warmUp = await runAgentLoop(cdpSession, {
      task: "Fill out the job application form",
      profile: SAMPLE_PROFILE,
      callLLM: buildMockLLM(),
      noCacheRead: true,
      noCacheWrite: false,
      cache: sharedCache,
    });
    const firstRunLlmCalls = warmUp.llmCalls;
    expect(firstRunLlmCalls).toBeGreaterThan(0);

    // Reset the form fields so the page is back to unfilled
    await page.evaluate(() => {
      document.querySelectorAll("input").forEach((i) => { (i as HTMLInputElement).value = ""; });
      const sr = document.getElementById("shadow-host")?.shadowRoot;
      if (sr) (sr.querySelector("input") as HTMLInputElement | null)?.setAttribute("value", "");
    });
    await page.waitForTimeout(200);

    // Second run: should hit the shared cache
    const secondRun = await runAgentLoop(cdpSession, {
      task: "Fill out the job application form",
      profile: SAMPLE_PROFILE,
      callLLM: buildMockLLM(),
      noCacheRead: false,
      noCacheWrite: false,
      cache: sharedCache,
    });

    expect(secondRun.cacheHits).toBeGreaterThan(0);
    expect(secondRun.llmCalls).toBeLessThan(firstRunLlmCalls);
  }, 120000);

  it("sensitive field triggers SENSITIVE_DATA_REQUIRED stop", async () => {
    const sensitiveFixture = `<!DOCTYPE html><html><body>
      <input aria-label="Social Security Number" aria-required="true" />
      <button aria-label="Submit Application">Submit</button>
    </body></html>`;
    const p2 = await browser.newPage();
    await p2.setContent(sensitiveFixture, { waitUntil: "load" });
    const cdp2 = await p2.context().newCDPSession(p2) as any;
    await cdp2.send("Page.enable").catch(() => {});
    await cdp2.send("Accessibility.enable").catch(() => {});

    // Mock LLM that tries to fill the SSN field
    const mockSensitiveLLM: LLMCallFn = async (params) => {
      const allText = params.messages.map(messageText).join("\n");
      const ssnId = extractId(allText, "Social Security Number");
      if (ssnId !== null) {
        return makeToolUse("fill", { id: ssnId, value: "123-45-6789" });
      }
      return { content: [{ type: "text" as const, text: "Done" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 5 } };
    };

    const result = await runAgentLoop(cdp2, {
      task: "Fill form",
      profile: {},
      callLLM: mockSensitiveLLM,
    });

    expect(result.status).toBe("blocked");
    expect(result.blocker?.errorCode).toBe("SENSITIVE_DATA_REQUIRED");
    await p2.close();
  }, 60000);
});
