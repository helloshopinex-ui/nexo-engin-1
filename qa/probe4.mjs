import { setup } from './lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1400, height: 880 });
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
const rows = await page.evaluate(() => {
  const items = [...document.querySelectorAll('#nexo-hierarchy [role=treeitem]')].slice(0,4);
  return items.map(el => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return { h: Math.round(r.height), w: Math.round(r.width), top: Math.round(r.top), cls: el.className, display: cs.display, minH: cs.minHeight };
  });
});
console.log(JSON.stringify(rows, null, 1));
const layers = await page.evaluate(() => {
  const el = document.querySelector('#nexo-hierarchy .panel-body');
  const cs = el && getComputedStyle(el);
  return cs ? { display: cs.display, dir: cs.flexDirection } : null;
});
console.log('tree container', layers);
await page.evaluate(() => document.querySelector('#nexo-hierarchy [role=treeitem]').scrollIntoView());
await browser.close();
