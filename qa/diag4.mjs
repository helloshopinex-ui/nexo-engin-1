import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, click } = await setup();
await signInAndCreateProject(page, click);
const info = await page.evaluate(() => {
  const b = document.querySelector('[aria-label="Settings"]');
  return { found: !!b, tag: b?.tagName, disabled: b?.disabled, cls: b?.className, html: b?.outerHTML.slice(0,120) };
});
console.log(info);
await page.evaluate(() => document.querySelector('[aria-label="Settings"]').click());
await page.waitForTimeout(1200);
console.log('dialogs:', await page.locator('[role=dialog]').count());
console.log('body has Settings tab?', await page.evaluate(() => document.body.textContent.includes('AI agent access')));
// try mousedown/up sequence too
await page.evaluate(() => {
  const b = document.querySelector('[aria-label="Settings"]');
  for (const t of ['pointerdown','mousedown','pointerup','mouseup','click']) b.dispatchEvent(new MouseEvent(t, { bubbles: true }));
});
await page.waitForTimeout(1200);
console.log('dialogs after full seq:', await page.locator('[role=dialog]').count());
await browser.close();
