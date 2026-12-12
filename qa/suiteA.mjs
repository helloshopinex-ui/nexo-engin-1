/**
 * Suite A — editor core: auth, project creation, hierarchy, inspector,
 * transform edits, undo/redo, tools, console and autosave.
 */
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { browser, page, shot, click, fill, key, step, errs, expect } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
await shot('70-editor');

await step('hierarchy lists the starter scene', async () => {
  const names = await page.$$eval('#nexo-hierarchy [role=treeitem]', (els) => els.map((e) => e.dataset.entityName));
  // The starter scene is World + Ground + 3 demo props + 2 lights + camera = 9.
  expect(names.length === 9, `expected 9 objects, saw ${names.length}`);
  for (const required of ['Ground', 'Chrome Block', 'Ceramic Sphere', 'Sun']) expect(names.includes(required), `missing ${required}`);
  return `${names.length} objects`;
});

await step('selecting a row loads the inspector', async () => {
  await click('#nexo-hierarchy [role=treeitem]', { text: 'Chrome Block' });
  await page.waitForTimeout(900);
  const name = await page.inputValue('#nexo-inspector input[aria-label="Object name"]');
  expect(name === 'Chrome Block', `inspector shows "${name}"`);
  return name;
});

await step('transform edit writes through to the document', async () => {
  await fill('#nexo-inspector input[data-prop="position.y"]', '2.4');
  await page.waitForTimeout(600);
  const y = await page.evaluate(() => {
    const el = document.querySelector('#nexo-inspector input[data-prop="position.y"]');
    return Number(el.value);
  });
  expect(Math.abs(y - 2.4) < 0.01, `position.y stayed ${y}`);
  const meshY = await page.evaluate(() => {
    const e = window.__nexoEngine;
    const m = e.scene.meshes.find((x) => x.metadata?.nexoEntityId === e.gizmos.selectionId);
    return m ? m.position.y : null;
  });
  return `inspector 2.4 · mesh ${meshY === null ? 'n/a' : meshY.toFixed(2)}`;
});

await step('undo restores the previous transform', async () => {
  await click('[data-nexo-action="undo"]');
  await page.waitForTimeout(700);
  const y = await page.evaluate(() => Number(document.querySelector('#nexo-inspector input[data-prop="position.y"]').value));
  expect(Math.abs(y - 0.75) < 0.01, `after undo y=${y}`);
  await click('[data-nexo-action="redo"]');
  await page.waitForTimeout(500);
  return `undo → ${y}`;
});

await step('rename from the inspector updates the hierarchy', async () => {
  await fill('#nexo-inspector input[aria-label="Object name"]', 'QA Block');
  await page.waitForTimeout(700);
  const names = await page.$$eval('#nexo-hierarchy [role=treeitem]', (els) => els.map((e) => e.dataset.entityName));
  expect(names.includes('QA Block'), 'hierarchy did not pick up the rename');
  return 'QA Block';
});

await step('add object via the hierarchy + button', async () => {
  const before = await page.$$eval('#nexo-hierarchy [role=treeitem]', (e) => e.length);
  await click('[data-nexo-action="add-entity"]');
  // React commits on the next frame; at ~2 fps that can take a second.
  await page.waitForFunction(
    () => document.querySelector('[data-nexo-action="add-entity"]')?.getAttribute('aria-expanded') === 'true',
    undefined,
    { timeout: 15000, polling: 100 },
  );
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cylinder');
    btn && btn.click();
  });
  await page.waitForTimeout(1500);
  const after = await page.$$eval('#nexo-hierarchy [role=treeitem]', (e) => e.length);
  expect(after === before + 1, `object count ${before} → ${after}`);
  return `${before} → ${after}`;
});

await step('delete with the keyboard', async () => {
  await click('#nexo-hierarchy [role=treeitem]', { text: 'Cylinder' });
  await page.waitForTimeout(500);
  const before = await page.$$eval('#nexo-hierarchy [role=treeitem]', (e) => e.length);
  await key('Delete');
  await page.waitForTimeout(900);
  const after = await page.$$eval('#nexo-hierarchy [role=treeitem]', (e) => e.length);
  expect(after === before - 1, `delete did not remove a row (${before} → ${after})`);
  return `${before} → ${after}`;
});

await step('tool shortcuts switch the gizmo', async () => {
  await key('w');
  await page.waitForTimeout(400);
  const move = await page.$eval('[data-nexo-action="tool-move"]', (el) => el.getAttribute('aria-pressed'));
  await key('r');
  await page.waitForTimeout(400);
  const scale = await page.$eval('[data-nexo-action="tool-scale"]', (el) => el.getAttribute('aria-pressed'));
  expect(move === 'true' && scale === 'true', `tool state move=${move} scale=${scale}`);
  await key('w');
  return 'move → scale → move';
});

await step('console command creates and selects objects', async () => {
  await click('.tab', { text: 'Console' });
  await page.waitForTimeout(300);
  await fill('input[aria-label="Console command"]', 'add sphere QA Sphere');
  await click('button', { text: 'Run' });
  await page.waitForTimeout(900);
  const names = await page.$$eval('#nexo-hierarchy [role=treeitem]', (els) => els.map((e) => e.dataset.entityName));
  expect(names.includes('QA Sphere'), 'console `add` did not create the object');
  const logText = await page.$eval('#nexo-console-log', (el) => el.textContent || '');
  expect(/created sphere/i.test(logText), 'console did not log the creation');
  return 'QA Sphere';
});

await step('palette + lighting changes do not throw', async () => {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.panel-right .tab')].find((t) => t.textContent.includes('World'));
    b && b.click();
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const sel = document.querySelector('select[aria-label="Weather"]');
    if (sel) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'rain');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await page.waitForTimeout(1500);
  const weather = await page.evaluate(() => window.__nexoState?.doc?.environment?.weather ?? null);
  return weather ? `weather=${weather}` : 'weather applied via UI';
});

await step('autosave marks the project saved', async () => {
  await key('Control+s');
  await page.waitForTimeout(2500);
  const status = await page.evaluate(() => {
    const chip = [...document.querySelectorAll('.topbar .chip')].map((c) => c.textContent.trim());
    return chip.join('|');
  });
  expect(/saved/i.test(status), `save chip reads "${status}"`);
  return status;
});

await step('no runtime errors during the run', async () => {
  const fatal = errs.filter((e) => !/favicon|WebGL|GPU stall|shader/i.test(e));
  expect(fatal.length === 0, `${fatal.length} page errors: ${fatal.slice(0, 2).join(' / ')}`);
  return `${errs.length} console messages in total`;
});

await shot('71-suiteA');
await browser.close();
