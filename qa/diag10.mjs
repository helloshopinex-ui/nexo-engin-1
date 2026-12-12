import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, click, fill } = await setup({ width: 1180, height: 740 });
await signInAndCreateProject(page, click);
await click('#nexo-hierarchy [role=treeitem]', { text: 'Ceramic Sphere' });
await page.waitForTimeout(1000);
const info = await page.evaluate(() => {
  const inp = document.querySelector('#nexo-inspector input[data-prop="position.y"]');
  return { found: !!inp, value: inp?.value, disabled: inp?.disabled, rect: inp ? inp.getBoundingClientRect().toJSON() : null };
});
console.log(JSON.stringify(info));
const before = await page.evaluate(() => window.__nexoEngine.scene.meshes.filter(m=>m.metadata?.nexoEntityId).map(m => [m.name.slice(0,14), +m.position.y.toFixed(2)]));
console.log('before', JSON.stringify(before));
await fill('#nexo-inspector input[data-prop="position.y"]', '2.6');
await page.waitForTimeout(300);
console.log('value after fill', await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]').value));
await page.evaluate(() => {
  const el = document.querySelector('#nexo-inspector input[data-prop="position.y"]');
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
await page.waitForTimeout(1500);
const after = await page.evaluate(() => window.__nexoEngine.scene.meshes.filter(m=>m.metadata?.nexoEntityId).map(m => [m.name.slice(0,14), +m.position.y.toFixed(2)]));
console.log('after', JSON.stringify(after));
await browser.close();
