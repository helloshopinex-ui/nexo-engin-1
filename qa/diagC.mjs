import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
await click('#nexo-hierarchy [role=treeitem]', { text: 'Chrome Block' });
await page.waitForTimeout(700);
// 1) does a change land in the store?
await page.evaluate(() => {
  const input = document.querySelector('#nexo-inspector input[data-prop="position.y"]');
  const before = window.__nexoDebug || [];
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2.4');
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(300);
console.log('after input only, y doc:', await page.evaluate(() => {
  // read the rendered input to see if the store round-tripped
  return document.querySelector('#nexo-inspector input[data-prop="position.y"]').value;
}));
await page.evaluate(() => {
  const input = document.querySelector('#nexo-inspector input[data-prop="position.y"]');
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.blur();
});
await page.waitForTimeout(600);
console.log('after change+blur:', await page.evaluate(() => document.querySelector('#nexo-inspector input[data-prop="position.y"]').value),
  'undo disabled', await page.$eval('[data-nexo-action="undo"]', e=>e.disabled));
// 2) direct store poke through the module graph: dispatcher event used by console `save`
await page.evaluate(() => window.dispatchEvent(new CustomEvent('kosmos:frame')));
await page.waitForTimeout(300);
console.log('toast text:', await page.evaluate(() => document.querySelector('.toast')?.textContent ?? 'none'));
await browser.close();
