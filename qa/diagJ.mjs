import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click, fill } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
await click('#nexo-hierarchy [role=treeitem]', { text: 'Chrome Block' });
await page.waitForTimeout(700);
const undoState = () => page.$eval('[data-nexo-action="undo"]', (e) => ({ disabled: e.disabled, hist: e.dataset.history }));
console.log('before edit', JSON.stringify(await undoState()));
await fill('#nexo-inspector input[data-prop="position.y"]', '2.4');
await page.waitForTimeout(1200);
console.log('after edit', JSON.stringify(await undoState()), await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]').value));
await page.evaluate(() => document.querySelector('[data-nexo-action="undo"]').click());
await page.waitForTimeout(1200);
console.log('after undo', JSON.stringify(await undoState()), await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]')?.value), 'toast:', await page.evaluate(() => document.querySelector('.toast')?.textContent ?? 'none'));
await fill('#nexo-inspector input[aria-label="Object name"]', 'QA Block');
await page.waitForTimeout(1200);
console.log('name input now', await page.inputValue('#nexo-inspector input[aria-label="Object name"]'),
  'tree', await page.$$eval('#nexo-hierarchy [role=treeitem]', els => els.map(e=>e.dataset.entityName).join(',')));
await browser.close();
