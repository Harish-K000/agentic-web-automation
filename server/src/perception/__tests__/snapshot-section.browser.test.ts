/**
 * Generic-labeled controls need section context. On Workday's "My Experience"
 * page the Work Experience and Education sections each expose a button whose only
 * accessible name is "Add" — indistinguishable in the snapshot, so the agent
 * skipped both. captureSnapshot now attaches the nearest section heading so the
 * LLM can tell "Add (Work Experience)" from "Add (Education)".
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot, type Snapshot } from "../snapshot.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body style="margin:0">
  <section style="padding:10px">
    <h3>Work Experience</h3>
    <button aria-label="Add" style="width:80px;height:30px">Add</button>
  </section>
  <section style="padding:10px">
    <h3>Education</h3>
    <button aria-label="Add" style="width:80px;height:30px">Add</button>
  </section>
</body>
</html>`;

describe("captureSnapshot — section context", () => {
  let browser: Browser;
  let snapshot: Snapshot;

  beforeAll(async () => {
    browser = await chromium.launch();
    const page: Page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(200);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});
    snapshot = await captureSnapshot(cdp as any);
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("attaches the nearest section heading to generic Add buttons", () => {
    const adds = snapshot.elements.filter((e) => e.role === "button" && e.label === "Add");
    expect(adds.length).toBe(2);
    const sections = adds.map((e) => e.section).sort();
    expect(sections).toEqual(["Education", "Work Experience"]);
  });
});
