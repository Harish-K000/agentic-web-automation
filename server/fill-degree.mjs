import { chromium } from 'playwright-core';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0]?.pages()[0];

// Find the "Select One" button in the Degree field and click it
const degreeBtn = await page.evaluate(() => {
  const allEls = [...document.querySelectorAll('[data-automation-id], button, [role="button"], [role="combobox"]')];
  for (const el of allEls) {
    const autoId = el.getAttribute('data-automation-id') || '';
    const text = el.textContent?.trim() || '';
    if ((autoId.includes('degree') || autoId.includes('Degree')) && el.offsetParent) {
      return { found: true, autoId, text: text.slice(0, 60), tag: el.tagName };
    }
  }
  // Find by nearby text context - look for "Select One" near "Degree"
  const labels = [...document.querySelectorAll('label, [data-automation-id*="label"]')];
  for (const lbl of labels) {
    if (/degree/i.test(lbl.textContent) && lbl.offsetParent) {
      const container = lbl.closest('[data-automation-id*="formField"]') || lbl.parentElement?.parentElement;
      if (container) {
        const btn = container.querySelector('button, [role="combobox"], [role="button"]');
        if (btn) return { found: true, tag: btn.tagName, text: btn.textContent?.trim().slice(0, 60), autoId: btn.getAttribute('data-automation-id') || '' };
      }
    }
  }
  return { found: false };
});
console.log('Degree button:', degreeBtn);

// Try clicking the Degree "Select One" button by finding it via text proximity
// Workday degree field often has data-automation-id="degree" or similar
const degreeLocators = [
  page.locator('[data-automation-id="degree"]'),
  page.locator('[data-automation-id*="formField-degree"] button, [data-automation-id*="formField-degree"] [role="combobox"]'),
  page.locator('button').filter({ hasText: 'Select One' }),
  page.locator('[role="combobox"]').filter({ hasText: 'Select One' }),
];

let clicked = false;
for (const loc of degreeLocators) {
  const cnt = await loc.count().catch(() => 0);
  if (cnt > 0 && await loc.first().isVisible().catch(() => false)) {
    console.log('Clicking degree dropdown...');
    await loc.first().click({ timeout: 3000 });
    await page.waitForTimeout(1000);
    clicked = true;
    break;
  }
}

if (!clicked) {
  // Last resort: click any "Select One" that's visible and near degree error
  const selectOneBtns = await page.locator('button:visible, [role="combobox"]:visible').filter({ hasText: 'Select One' }).all();
  console.log(`Found ${selectOneBtns.length} "Select One" buttons`);
  if (selectOneBtns.length > 0) {
    await selectOneBtns[0].click({ timeout: 3000 });
    await page.waitForTimeout(1000);
    clicked = true;
  }
}

// Check what options appeared
const opts = await page.locator('[data-automation-id="promptOption"]:visible, [role="option"]:visible').allTextContents().catch(() => []);
console.log('Degree options:', opts.slice(0, 10));

// Select Master of Science
if (opts.length > 0) {
  const masterOpt = page.locator('[data-automation-id="promptOption"], [role="option"]').filter({ hasText: /master of science/i });
  const masterGeneric = page.locator('[data-automation-id="promptOption"], [role="option"]').filter({ hasText: /master/i });

  if (await masterOpt.count() > 0) {
    await masterOpt.first().click();
    console.log('Selected Master of Science');
  } else if (await masterGeneric.count() > 0) {
    const txt = await masterGeneric.first().textContent();
    await masterGeneric.first().click();
    console.log('Selected:', txt?.trim());
  }
  await page.waitForTimeout(800);
}

// Check errors
const errors = await page.evaluate(() => {
  const t = document.body.innerText;
  const idx = t.indexOf('Errors Found');
  return idx >= 0 ? t.slice(idx, idx + 150) : 'No errors!';
});
console.log('\nErrors:', errors);

// Click Save and Continue if no errors
if (!errors.includes('Errors Found') || !errors.includes('Degree')) {
  const saveBtn = page.getByRole('button', { name: /save and continue/i });
  if (await saveBtn.isVisible().catch(() => false)) {
    console.log('Clicking Save and Continue...');
    await saveBtn.click();
    await page.waitForTimeout(2500);
    const state = await page.evaluate(() => document.body.innerText.slice(0, 200));
    console.log('Page after save:', state);
  }
}

await browser.close();
