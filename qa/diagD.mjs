import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
const names = async () => (await page.$$eval('#nexo-hierarchy [role=treeitem]', els => els.map(e => e.dataset.entityName)));
console.log('start', (await names()).join(','));
await click('[data-nexo-action="add-entity"]');
await page.waitForTimeout(500);
const menu = await page.evaluate(() => {
  const m = document.querySelector('.context-menu');
  return m ? [...m.querySelectorAll('button')].map(b => b.textContent.trim()) : 'NO MENU';
});
console.log('menu', JSON.stringify(menu));
await page.evaluate(() => { const b=[...document.querySelectorAll('.context-menu button')].find(x=>x.textContent.trim()==='Cylinder'); b&&b.click(); });
await page.waitForTimeout(1500);
console.log('after add', (await names()).join(','));
await browser.close();
