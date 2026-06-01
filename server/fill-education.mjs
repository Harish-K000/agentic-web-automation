import { chromium } from 'playwright-core';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0]?.pages()[0];

// Check the education section DOM
const eduSection = await page.evaluate(() => {
  const text = document.body.innerText;
  const idx = text.indexOf('School or University');
  return text.slice(Math.max(0, idx - 50), idx + 400);
});
console.log('Education section:\n', eduSection);

// Find education inputs - Workday uses searchBox for school/degree
// Scroll to education section first
await page.evaluate(() => {
  const els = [...document.querySelectorAll('*')];
  const el = els.find(e => e.textContent?.includes('School or University') && e.offsetParent);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
await page.waitForTimeout(1000);

// Find all visible searchBox inputs
const inputs = await page.locator('input[data-automation-id="searchBox"]:visible, input[data-uxi-widget-type="selectinput"]:visible').all();
console.log(`Found ${inputs.length} visible search inputs`);
for (let i = 0; i < inputs.length; i++) {
  const val = await inputs[i].inputValue().catch(() => '');
  const placeholder = await inputs[i].getAttribute('placeholder').catch(() => '');
  console.log(`  Input ${i}: value="${val}" placeholder="${placeholder}"`);
}

// Fill School - find the one near "School or University" label
const schoolField = page.locator('[data-automation-id="formField-school"] input, [data-automation-id*="school"] input').first();
const schoolVisible = await schoolField.isVisible().catch(() => false);

if (schoolVisible) {
  console.log('\nFilling School...');
  await schoolField.click();
  await page.waitForTimeout(500);
  await schoolField.fill('University at Buffalo');
  await page.waitForTimeout(600);
  await schoolField.press('Enter');
  await page.waitForTimeout(2000);

  const schoolOpt = page.locator('[data-automation-id="promptOption"]').filter({ hasText: /university at buffalo/i });
  if (await schoolOpt.count() > 0) {
    await schoolOpt.first().click();
    console.log('Selected University at Buffalo');
    await page.waitForTimeout(800);
  } else {
    const opts = await page.locator('[data-automation-id="promptOption"]').allTextContents();
    console.log('School options:', opts.slice(0, 5));
  }
} else {
  console.log('School field not found with formField-school selector, trying text-based...');
  // Try to find all text inputs near "School or University" text
  const allInputs = await page.locator('input[type="text"]:visible').all();
  console.log(`Total visible text inputs: ${allInputs.length}`);
}

// Fill Degree
const degreeField = page.locator('[data-automation-id="formField-degree"] input, [data-automation-id*="degree"] input').first();
const degreeVisible = await degreeField.isVisible().catch(() => false);

if (degreeVisible) {
  console.log('\nFilling Degree...');
  await degreeField.click();
  await page.waitForTimeout(500);
  await degreeField.fill('Master');
  await page.waitForTimeout(600);
  await degreeField.press('Enter');
  await page.waitForTimeout(2000);

  const degreeOpt = page.locator('[data-automation-id="promptOption"]').filter({ hasText: /master/i });
  if (await degreeOpt.count() > 0) {
    await degreeOpt.first().click();
    console.log('Selected Master degree');
    await page.waitForTimeout(800);
  } else {
    const opts = await page.locator('[data-automation-id="promptOption"]').allTextContents();
    console.log('Degree options:', opts.slice(0, 8));
  }
}

// Check errors after
const errors = await page.evaluate(() => {
  const t = document.body.innerText;
  const idx = t.indexOf('Errors Found');
  return idx >= 0 ? t.slice(idx, idx + 300) : 'No errors';
});
console.log('\nErrors after fill:', errors);

await browser.close();
