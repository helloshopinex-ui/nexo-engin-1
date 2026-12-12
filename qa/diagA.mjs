import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click, fill, step, errs } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
const st = async () => page.evaluate(() => {
  const s = window.__nexoState;
  return s ? { canUndo: s.canUndo(), canRedo: s.canRedo(), saveStatus: s.saveStatus, ents: s.doc.entities.length, primary: s.primaryId } : 'no __nexoState';
});
console.log('state:', JSON.stringify(await st()));
await click('#nexo-hierarchy [role=treeitem]', { text: 'Chrome Block' });
await page.waitForTimeout(800);
console.log('after select:', JSON.stringify(await st()));
await fill('#nexo-inspector input[data-prop="position.y"]', '2.4');
await page.waitForTimeout(900);
console.log('after edit:', JSON.stringify(await st()));
console.log('y input:', await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]').value));
console.log('undo btn disabled:', await page.$eval('[data-nexo-action="undo"]', el => el.disabled));
// try programmatic undo through the store
await page.evaluate(() => window.__nexoState.undo());
await page.waitForTimeout(700);
console.log('after store undo:', JSON.stringify(await st()), 'y=', await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]')?.value));
// menu check
const menu = await page.evaluate(() => {
  const btn = document.querySelector('[data-nexo-action="add-entity"]');
  const r = btn.getBoundingClientRect();
  btn.click();
  return { rect: [r.x, r.y, r.width, r.height], open: !!document.querySelector('.context-menu') };
});
await page.waitForTimeout(400);
const menu2 = await page.evaluate(() => {
  const m = document.querySelector('.context-menu');
  return { open: !!m, items: m ? [...m.querySelectorAll('button')].map(b => b.textContent.trim()).slice(0, 6) : null };
});
console.log('menu:', JSON.stringify(menu), JSON.stringify(menu2));
console.log('errs', errs.slice(0, 5));
await browser.close();
