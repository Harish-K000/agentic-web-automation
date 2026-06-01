/**
 * One-shot: fill "How Did You Hear About Us?" with LinkedIn on Workday step 2,
 * then click Save and Continue.
 */
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0]?.pages()[0];
if (!page) { console.error('No page found'); process.exit(1); }

console.log('Current URL:', page.url());

// 1. Find the "How Did You Hear About Us?" search input
//    Workday uses input[data-automation-id="searchBox"] scoped to the source field
const searchInput = page.locator('#source--source, input[data-uxi-widget-type="selectinput"]').first();

const isVisible = await searchInput.isVisible().catch(() => false);
if (!isVisible) {
  // Fall back: find by scrolling to the error and locating nearby input
  console.log('Scrolling to the error field...');
  await page.locator('[data-automation-id="formField-source"]').scrollIntoViewIfNeeded().catch(() => {});
  await searchInput.scrollIntoViewIfNeeded().catch(() => {});
}

console.log('Clicking search input...');
await searchInput.click({ timeout: 5000 });
await page.waitForTimeout(800);

// 2. Type LinkedIn
console.log('Typing LinkedIn...');
await searchInput.fill('LinkedIn');
await page.waitForTimeout(500);
await searchInput.press('Enter');
await page.waitForTimeout(2000);

// 3. Wait for and click the LinkedIn option
console.log('Looking for LinkedIn option...');
const optionLocator = page.locator('[data-automation-id="promptOption"]').filter({ hasText: /linkedin/i });
const count = await optionLocator.count().catch(() => 0);
console.log(`Found ${count} LinkedIn option(s)`);

if (count > 0) {
  await optionLocator.first().click({ timeout: 5000 });
  console.log('Clicked LinkedIn option');
  await page.waitForTimeout(1000);
} else {
  // Try without Enter - just search
  console.log('No option found after Enter, trying search button...');
  const searchBtn = page.locator('[data-automation-id="promptSearchButton"]');
  if (await searchBtn.isVisible().catch(() => false)) {
    await searchBtn.click();
    await page.waitForTimeout(2000);
    const opt2 = page.locator('[data-automation-id="promptOption"]').filter({ hasText: /linkedin/i });
    if (await opt2.count().catch(() => 0) > 0) {
      await opt2.first().click({ timeout: 5000 });
      console.log('Clicked LinkedIn option after search button');
      await page.waitForTimeout(1000);
    } else {
      // List all visible options
      const opts = await page.locator('[data-automation-id="promptOption"]').allTextContents().catch(() => []);
      console.log('Available options:', opts.slice(0, 10));
    }
  }
}

// 4. Click Save and Continue
console.log('Clicking Save and Continue...');
const saveBtn = page.getByRole('button', { name: /save and continue/i });
if (await saveBtn.isVisible().catch(() => false)) {
  await saveBtn.click({ timeout: 5000 });
  await page.waitForTimeout(2000);
  console.log('Clicked Save and Continue');
} else {
  console.log('Save and Continue not visible, buttons:',
    await page.locator('button:visible').allTextContents().catch(() => []));
}

// 5. Check what step we're on
const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
console.log('\nPage state after:\n', bodyText);

await browser.close();
