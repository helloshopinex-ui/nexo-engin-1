import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click, errs } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
await page.evaluate(() => document.querySelector('[data-nexo-action="add-entity"]').click());
await page.waitForTimeout(800);
console.log(await page.evaluate(() => {
  const btn = document.querySelector('[data-nexo-action="add-entity"]');
  return {
    wrapper: btn.parentElement.outerHTML.slice(0, 900),
    hasShapes: document.body.innerText.includes('Shapes'),
    hasDirLight: document.body.innerText.includes('Directional light'),
  };
}));
console.log('errs', errs.slice(0, 4));
await browser.close();
