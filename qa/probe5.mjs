import { setup } from './lib.mjs';
const { browser, page, click, shot, errs } = await setup({ width: 1440, height: 900 });
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await click('button', { text: 'Create account' });
await page.waitForSelector('#auth-name');
await page.fill('#auth-name', 'QA Studio');
await page.fill('#auth-email', `qa${Date.now().toString(36)}@studio.com`);
await page.fill('#auth-password', 'Sup3rSecret!pass');
await click('button[type=submit]');
await page.waitForSelector('.hub');
await click('button', { text: 'Create the starter scene' });
await page.waitForSelector('canvas[data-testid="viewport-canvas"]');
await page.waitForTimeout(4000);
await click('#nexo-hierarchy [role=treeitem]', { text: 'Chrome Block' });
await page.waitForTimeout(1200);
await shot('p8-inspector');
const info = await page.evaluate(() => ({
  name: document.querySelector('#nexo-inspector input[aria-label="Object name"]')?.value,
  props: [...document.querySelectorAll('#nexo-inspector [data-prop]')].map(e => e.getAttribute('data-prop')).slice(0, 12),
  sections: [...document.querySelectorAll('#nexo-inspector .section-head')].map(e => e.textContent?.trim()),
}));
console.log(JSON.stringify(info, null, 1));
console.log('errors', errs.slice(0, 6));
await click('[data-tab="material"]').catch(()=>{});
await page.evaluate(() => { const b=[...document.querySelectorAll('.panel-right .tab')].find(t=>t.textContent.includes('Material')); b&&b.click(); });
await page.waitForTimeout(700);
await shot('p9-material');
await browser.close();
