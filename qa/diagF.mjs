import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click, errs } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
const res = await page.evaluate(() => new Promise((resolve) => {
  const btn = document.querySelector('[data-nexo-action="add-entity"]');
  btn.click();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    resolve({
      expanded: btn.getAttribute('aria-expanded'),
      menu: !!document.querySelector('#nexo-hierarchy .card'),
      cards: document.querySelectorAll('.card').length,
      sameBtn: btn === document.querySelector('[data-nexo-action="add-entity"]'),
    });
  }));
}));
console.log(JSON.stringify(res));
await page.waitForTimeout(1200);
console.log('later:', await page.evaluate(() => ({ exp: document.querySelector('[data-nexo-action="add-entity"]').getAttribute('aria-expanded'), cards: document.querySelectorAll('.card').length })));
console.log('errs', errs.slice(0,5));
await browser.close();
