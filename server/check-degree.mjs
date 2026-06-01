import { chromium } from 'playwright-core';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0]?.pages()[0];

// Get full education section HTML snippet
const eduHTML = await page.evaluate(() => {
  const text = document.body.innerText;
  const idx = text.indexOf('Education');
  if (idx < 0) return 'No education section found';

  // Find the education section DOM node
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (node.textContent.trim() === 'Education') {
      let el = node.parentElement;
      for (let i = 0; i < 5; i++) {
        if (!el) break;
        const autoId = el.getAttribute('data-automation-id') || '';
        if (autoId.includes('education') || autoId.includes('Education')) {
          return el.outerHTML.slice(0, 3000);
        }
        el = el.parentElement;
      }
      // Just return nearby text
      return text.slice(idx, idx + 600);
    }
  }
  return text.slice(idx, idx + 600);
});

console.log('Education section:\n', eduHTML.slice(0, 800));

// Also find any dropdowns/selects related to degree
const selects = await page.evaluate(() => {
  return [...document.querySelectorAll('select')].map(s => ({
    id: s.id, name: s.name,
    autoId: s.getAttribute('data-automation-id'),
    visible: s.offsetParent !== null,
    options: [...s.options].map(o => o.text).slice(0, 5)
  }));
});
console.log('\nAll selects:', selects);

// Check for Workday select buttons (non-searchBox selects)
const selectBtns = await page.evaluate(() => {
  return [...document.querySelectorAll('[data-automation-id="selectWidget"], [data-uxi-widget-type="select"], [role="combobox"]')]
    .filter(e => e.offsetParent !== null)
    .map(e => ({
      tag: e.tagName, autoId: e.getAttribute('data-automation-id'),
      uxiType: e.getAttribute('data-uxi-widget-type'),
      text: e.textContent?.trim().slice(0, 60), visible: true
    }));
});
console.log('\nWorkday selects:', selectBtns.slice(0, 10));

await browser.close();
