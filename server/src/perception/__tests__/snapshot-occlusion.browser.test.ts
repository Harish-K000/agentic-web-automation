/**
 * Task 2 gate — occlusion metadata + invalid flag.
 *
 * - A field fully under a role="dialog" modal overlay is DROPPED (unreachable).
 * - A field whose top edge sits under a position:sticky header is KEPT but
 *   flagged occluded (incidental overlap, still fillable).
 * - aria-invalid is surfaced as SnapshotElement.invalid.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot, type Snapshot } from "../snapshot.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body style="margin:0">
  <!-- sticky header (z=5) sitting over the top strip of the page -->
  <div style="position:sticky;top:0;height:60px;background:#eee;z-index:5">Header</div>

  <!-- center (~y=35) falls under the header; header has higher z-index -->
  <input id="under-sticky" aria-label="Under Sticky"
         style="position:fixed;top:20px;left:10px;width:200px;height:30px;z-index:1" />

  <!-- clear of everything -->
  <input id="plain" aria-label="Plain Field"
         style="position:fixed;top:120px;left:10px;width:200px;height:30px" />
  <input id="bad" aria-label="Bad Field" aria-invalid="true"
         style="position:fixed;top:170px;left:10px;width:200px;height:30px" />

  <!-- modal dialog covering ONLY the region around 'Under Modal' -->
  <div role="dialog" aria-modal="true"
       style="position:fixed;top:300px;left:0;width:320px;height:90px;background:rgba(0,0,0,0.5);z-index:9999">
    <input id="in-modal" aria-label="Inside Modal"
           style="position:absolute;top:10px;left:40px;width:200px;height:30px" />
  </div>

  <!-- fully under the modal overlay above → unreachable → dropped -->
  <input id="under-modal" aria-label="Under Modal"
         style="position:fixed;top:320px;left:10px;width:200px;height:30px;z-index:1" />
</body>
</html>`;

describe("captureSnapshot — occlusion + invalid", () => {
  let browser: Browser;
  let snapshot: Snapshot;

  beforeAll(async () => {
    browser = await chromium.launch();
    const page: Page = await browser.newPage();
    await page.setViewportSize({ width: 800, height: 600 });
    await page.setContent(FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(300);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});
    snapshot = await captureSnapshot(cdp as any);
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  const byLabel = (l: string) => snapshot.elements.find((e) => e.label === l);

  it("drops a field fully covered by a modal overlay", () => {
    expect(byLabel("Under Modal")).toBeUndefined();
  });

  it("keeps the modal's own field", () => {
    expect(byLabel("Inside Modal")).toBeTruthy();
  });

  it("keeps a field under a sticky header but flags it occluded", () => {
    const el = byLabel("Under Sticky");
    expect(el).toBeTruthy();
    expect(el!.occluded).toBe(true);
  });

  it("does not flag a fully-visible field as occluded", () => {
    const el = byLabel("Plain Field");
    expect(el).toBeTruthy();
    expect(el!.occluded).toBeFalsy();
  });

  it("surfaces aria-invalid as invalid=true", () => {
    const el = byLabel("Bad Field");
    expect(el).toBeTruthy();
    expect(el!.invalid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Flaw 2 regression: a custom element that renders its own content inside an
// OPEN shadow root must NOT be reported occluded. The center-point pierce
// descends into el's own shadow tree, so the topmost node is a descendant in
// that shadow tree — `el.contains(top)` is false across the shadow boundary,
// which would wrongly flag the field. (Workday custom dropdowns hit this.)
// ---------------------------------------------------------------------------

const SHADOW_FIXTURE = `<!DOCTYPE html>
<html>
<body style="margin:0">
  <x-combo id="combo" role="textbox" aria-label="Shadow Combo" tabindex="0"
           style="position:fixed;top:50px;left:10px;width:200px;height:30px"></x-combo>
  <script>
    const host = document.getElementById('combo');
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<div style="width:100%;height:100%;background:#ddd">inner</div>';
  </script>
</body>
</html>`;

describe("captureSnapshot — open shadow self-content is not occlusion", () => {
  let browser: Browser;
  let snapshot: Snapshot;

  beforeAll(async () => {
    browser = await chromium.launch();
    const page: Page = await browser.newPage();
    await page.setViewportSize({ width: 800, height: 600 });
    await page.setContent(SHADOW_FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(300);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});
    snapshot = await captureSnapshot(cdp as any);
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("does not flag a field covered by its own open-shadow content as occluded", () => {
    const el = snapshot.elements.find((e) => e.label === "Shadow Combo");
    expect(el).toBeTruthy();
    expect(el!.occluded).toBeFalsy();
  });
});
