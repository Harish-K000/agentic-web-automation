/**
 * upload_file — resume/cover-letter upload is a hard requirement of every
 * application and was a total gap. Two parts:
 *  1. <input type="file"> must appear in the snapshot so the LLM can see it.
 *  2. uploadFile sets the file via CDP DOM.setFileInputFiles (JS cannot set
 *     input.files for security).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { captureSnapshot } from "../../perception/snapshot.js";
import { uploadFile } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <label for="resume">Resume</label>
  <input id="resume" type="file" aria-label="Resume Upload" />
</body>
</html>`;

describe("uploadFile", () => {
  let browser: Browser;
  let page: Page;
  let cdp: any;
  let resumePath: string;

  beforeAll(async () => {
    resumePath = join(tmpdir(), `agentic-resume-${Date.now()}.pdf`);
    writeFileSync(resumePath, "%PDF-1.4 fake resume");
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(200);
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Runtime.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("exposes the file input in the snapshot", async () => {
    const snap = await captureSnapshot(cdp);
    const fileEl = snap.elements.find((e) => e.tag === "input" && e.inputType === "file");
    expect(fileEl, "file input should be in the snapshot").toBeTruthy();
  });

  it("sets the chosen file on the input", async () => {
    const snap = await captureSnapshot(cdp);
    const fileEl = snap.elements.find((e) => e.tag === "input" && e.inputType === "file");
    expect(fileEl).toBeTruthy();

    const res = await uploadFile(cdp, fileEl!.id, resumePath);
    expect(res.ok, res.output).toBe(true);

    const name = await page.evaluate(() => {
      const el = document.getElementById("resume") as HTMLInputElement;
      return el.files && el.files[0] ? el.files[0].name : null;
    });
    expect(name).toMatch(/agentic-resume-\d+\.pdf/);
  }, 30000);
});
