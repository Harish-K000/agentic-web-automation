/**
 * captureSnapshot — alert/status message collection.
 *
 * Validation banners and inline errors are NON-interactive (role=alert|status),
 * so they never reach `elements`. This proves they're surfaced on `snapshot.messages`
 * so the agent learns WHY a submit was rejected, not just that a field is `invalid`.
 *
 * Like the sibling browser tests, Playwright is used only as a CDP transport, and
 * the CDP session is set up WITHOUT Runtime.enable — matching production's pruned
 * enableDomains() (the stealth change) and proving the snapshot still works.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot, type Snapshot } from "../snapshot.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <div role="alert">Please correct the errors below.</div>
  <form>
    <label for="email">Email</label>
    <input id="email" aria-label="Email" aria-invalid="true" required />
    <span role="alert">Email is required.</span>
    <div role="status">Saving…</div>
    <button type="submit" aria-label="Submit Application">Submit Application</button>
  </form>
</body>
</html>`;

describe("captureSnapshot — page messages", () => {
  let browser: Browser;
  let snapshot: Snapshot;

  beforeAll(async () => {
    browser = await chromium.launch();
    const page: Page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(300);

    const cdp = await page.context().newCDPSession(page);
    // Intentionally NO Runtime.enable — mirrors the pruned production enableDomains().
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});

    snapshot = await captureSnapshot(cdp as any);
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("collects alert text into snapshot.messages", () => {
    expect(snapshot.messages).toContain("Please correct the errors below.");
    expect(snapshot.messages).toContain("Email is required.");
  });

  it("collects status (live-region) text", () => {
    expect(snapshot.messages).toContain("Saving…");
  });

  it("does not leak alert/status nodes into the interactive element list", () => {
    const labels = snapshot.elements.map((e) => e.label);
    expect(labels).not.toContain("Please correct the errors below.");
    expect(labels).toContain("Email"); // the real field is still captured
  });
});
