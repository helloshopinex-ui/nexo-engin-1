import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, click, fill } = await setup({ width: 1180, height: 740 });
await signInAndCreateProject(page, click);
await click('#nexo-hierarchy [role=treeitem]', { text: 'Ceramic Sphere' });
await page.waitForTimeout(1000);
const probe = () => page.evaluate(() => {
  const e = window.__nexoEngine;
  const nodes = e.scene.transformNodes.map(n => [n.metadata?.nexoEntityId ?? n.name, +n.position.y.toFixed(2)]);
  return nodes;
});
console.log('before', JSON.stringify(await probe()));
await fill('#nexo-inspector input[data-prop="position.y"]', '2.6');
await page.evaluate(() => {
  const el = document.querySelector('#nexo-inspector input[data-prop="position.y"]');
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  el.blur();
});
await page.waitForTimeout(1500);
console.log('after ', JSON.stringify(await probe()));
await browser.close();
