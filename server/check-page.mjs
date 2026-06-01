import { chromium } from 'playwright-core';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0]?.pages()[0];
const text = await page.evaluate(() => document.body.innerText);
const errIdx = text.indexOf('Errors Found');
const stepIdx = text.indexOf('current step');
console.log('STEP:', text.slice(stepIdx, stepIdx+60));
if (errIdx >= 0) {
  console.log('\nERRORS:\n', text.slice(errIdx, errIdx+500));
} else {
  console.log('\nNo errors found');
  console.log('\nPage sample:\n', text.slice(200, 700));
}
await browser.close();
