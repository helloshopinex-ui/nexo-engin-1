import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click, errs } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
const r = await page.evaluate(() => {
  const btn = document.querySelector('[data-nexo-action="add-entity"]');
  const out = { found: !!btn, outer: btn?.outerHTML.slice(0, 200) };
  btn && btn.click();
  return out;
});
console.log(JSON.stringify(r, null, 1));
for (const wait of [100, 400, 1000]) {
  await page.waitForTimeout(wait);
  console.log(wait, await page.evaluate(() => ({
    menus: document.querySelectorAll('.context-menu').length,
    header: document.querySelector('#nexo-hierarchy')?.firstElementChild?.innerHTML.slice(0, 320),
  })));
}
console.log('errs', errs.slice(0,5));
await browser.close();
