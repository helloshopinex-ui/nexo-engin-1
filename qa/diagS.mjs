import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const out = (m) => fs.appendFileSync('/home/user/qa/diagS.log', m + '\n');
const { browser, page, click } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
await page.evaluate(() => {
  const b = [...document.querySelectorAll('.panel-right .tab')].find((x) => x.textContent.includes('World'));
  b?.click();
});
await page.waitForTimeout(2500);
out('selects: ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.panel-right select')].map((s) => ({ label: s.getAttribute('aria-label'), id: s.id, val: s.value, opts: s.options.length })))));
out('quality: ' + await page.evaluate(() => window.__nexoEngine.settings.renderer?.quality));
// change to low through the real element
const r = await page.evaluate(() => {
  const sel = [...document.querySelectorAll('.panel-right select')].find((s) => s.getAttribute('aria-label') === 'Quality preset');
  if (!sel) return 'not found';
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'low');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return 'set';
});
out('set: ' + r);
await page.waitForTimeout(2500);
out('quality after: ' + await page.evaluate(() => window.__nexoEngine.settings.renderer?.quality) + ' scale ' + await page.evaluate(() => window.__nexoEngine.postfx.getRenderScale()));
out('select val: ' + await page.evaluate(() => [...document.querySelectorAll('.panel-right select')].find((s) => s.getAttribute('aria-label') === 'Quality preset')?.value));
await browser.close();
