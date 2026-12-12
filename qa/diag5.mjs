import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, click, shot } = await setup();
await signInAndCreateProject(page, click);
await shot('20-studio');
try { await click('[aria-label="Settings"]'); console.log('helper click ok'); } catch (e) { console.log('helper click fail', e.message.split('\n')[0]); }
for (const d of [200, 1000, 2500]) {
  await page.waitForTimeout(d);
  console.log(`after ${d}ms dialogs=`, await page.locator('[role=dialog]').count());
}
await page.evaluate(() => document.querySelector('[aria-label="Settings"]').click());
await page.waitForTimeout(1000);
console.log('direct click dialogs=', await page.locator('[role=dialog]').count());
await browser.close();
