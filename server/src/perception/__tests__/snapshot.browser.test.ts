/**
 * Slice A gate — perception across the modern-browser edge cases.
 *
 * Proves captureSnapshot() finds interactive fields inside OPEN, CLOSED, and
 * NESTED shadow roots and a same-process iframe, each addressed by a stable
 * backendNodeId. Uses Playwright only as a CDP transport (newCDPSession); the
 * production path uses the raw CdpSession with the same `send` surface.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot, fieldsOf, type Snapshot } from "../snapshot.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <h1>Edge Case Form</h1>
  <form>
    <label for="plain">Plain Field</label>
    <input id="plain" aria-label="Plain Field" />

    <div id="open-host"></div>
    <div id="closed-host"></div>
    <div id="nested-host"></div>

    <iframe id="kid" srcdoc='
      <label for="ifi">Iframe Field</label>
      <input id="ifi" aria-label="Iframe Field" />
    '></iframe>

    <button type="submit" aria-label="Submit Application">Submit Application</button>
  </form>

  <script>
    // OPEN shadow
    const openRoot = document.getElementById('open-host').attachShadow({ mode: 'open' });
    openRoot.innerHTML = '<input aria-label="Open Shadow Field" />';

    // CLOSED shadow — invisible to document.querySelector, visible to the a11y tree
    const closedRoot = document.getElementById('closed-host').attachShadow({ mode: 'closed' });
    closedRoot.innerHTML = '<input aria-label="Closed Shadow Field" />';

    // NESTED shadow — shadow inside shadow
    const outer = document.getElementById('nested-host').attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    outer.appendChild(innerHost);
    const inner = innerHost.attachShadow({ mode: 'open' });
    inner.innerHTML = '<input aria-label="Nested Shadow Field" />';
  </script>
</body>
</html>`;

describe("captureSnapshot — modern browser edge cases", () => {
  let browser: Browser;
  let page: Page;
  let snapshot: Snapshot;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    // Let the srcdoc iframe and a11y tree settle.
    await page.waitForTimeout(400);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});

    snapshot = await captureSnapshot(cdp as any);
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  function labelExists(label: string): boolean {
    return snapshot.elements.some((e) => e.label === label);
  }

  it("captures the plain light-DOM field", () => {
    expect(labelExists("Plain Field")).toBe(true);
  });

  it("captures an OPEN shadow-root field", () => {
    expect(labelExists("Open Shadow Field")).toBe(true);
  });

  it("captures a CLOSED shadow-root field via the a11y tree (no piercer needed)", () => {
    expect(labelExists("Closed Shadow Field")).toBe(true);
  });

  it("captures a NESTED (shadow-in-shadow) field", () => {
    expect(labelExists("Nested Shadow Field")).toBe(true);
  });

  it("captures a same-process iframe field via per-frame AX merge", () => {
    expect(labelExists("Iframe Field")).toBe(true);
  });

  it("addresses every element by a stable numeric backendNodeId", () => {
    expect(snapshot.elements.length).toBeGreaterThan(0);
    for (const el of snapshot.elements) {
      expect(typeof el.id).toBe("number");
      expect(el.id).toBeGreaterThan(0);
    }
    // ids are unique
    const ids = snapshot.elements.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("exposes the submit button and classifies fields vs buttons", () => {
    expect(labelExists("Submit Application")).toBe(true);
    const fieldLabels = fieldsOf(snapshot).map((f) => f.label);
    expect(fieldLabels).toContain("Plain Field");
    expect(fieldLabels).toContain("Closed Shadow Field");
    expect(fieldLabels).not.toContain("Submit Application");
  });
});
