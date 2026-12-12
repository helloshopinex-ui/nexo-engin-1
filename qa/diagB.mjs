import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click, fill } = await setup({ width: 1440, height: 900 });
await signInAndCreateProject(page, click);
await waitForEngine(page);
console.log('undo disabled at start:', await page.$eval('[data-nexo-action="undo"]', el => el.disabled));
await click('#nexo-hierarchy [role=treeitem]', { text: 'Chrome Block' });
await page.waitForTimeout(800);
console.log('undo disabled after select:', await page.$eval('[data-nexo-action="undo"]', el => el.disabled));
await fill('#nexo-inspector input[data-prop="position.y"]', '2.4');
for (const t of [100, 300, 600, 1200, 2000]) {
  await page.waitForTimeout(t);
  console.log(t, 'undo disabled:', await page.$eval('[data-nexo-action="undo"]', el => el.disabled),
    'y:', await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]')?.value),
    'chip:', await page.evaluate(() => [...document.querySelectorAll('.topbar .chip')].map(c=>c.textContent.trim()).join('|')));
}
// what does the undo button actually invoke?
await page.evaluate(() => document.querySelector('[data-nexo-action="undo"]').click());
await page.waitForTimeout(900);
console.log('after click undo, y:', await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]')?.value));
console.log('disabled:', await page.$eval('[data-nexo-action="undo"]', el => el.disabled));
await browser.close();
