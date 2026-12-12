import fs from 'node:fs';
import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, ctx, page, shot, click, fill, step, errs } = await setup({ width: 1500, height: 900 });
await signInAndCreateProject(page, click);
await shot('60-editor');

await step('hierarchy select -> inspector + single gizmo', async () => {
  await click('#nexo-hierarchy [role=treeitem]', { text: 'Chrome Block' });
  await page.waitForTimeout(1200);
  const name = await page.inputValue('#nexo-inspector input[aria-label="Object name"]');
  if (name !== 'Chrome Block') throw new Error('inspector name ' + name);
  const gizmos = await page.evaluate(() => {
    const sc = window.__nexoEngine.gizmos;
    const layer = sc._gizmoLayer?.utilityLayerScene ?? null;
    return layer ? layer.meshes.filter(m => m.isEnabled() && m.isVisible).length : -1;
  });
  console.log('     visible util meshes:', gizmos);
});

await step('transform edit via inspector', async () => {
  const sel = '#nexo-inspector input[data-prop="position"][data-axis="1"]';
  await fill(sel, '2.4');
  await page.waitForTimeout(800);
  const y = await page.evaluate(() => window.__nexoEngine.scene.meshes.find(m => m.metadata?.nexoEntityId)?.position.y ?? null);
  console.log('     mesh y:', y);
});

await step('undo / redo', async () => {
  const before = await page.evaluate(() => window.__nexoState?.doc?.entities?.length ?? -1);
  await click('[data-nexo-action="undo"]');
  await page.waitForTimeout(600);
  await click('[data-nexo-action="redo"]');
  await page.waitForTimeout(600);
  console.log('     entities (doc hook -1 = not exposed):', before);
});

await step('world: dusk + rain', async () => {
  await click('[role=tab]', { text: 'World' });
  await page.waitForTimeout(800);
  await click('button', { text: 'Dusk' });
  await page.waitForTimeout(2500);
  await shot('61-dusk');
  const weather = await page.$('select[aria-label="Weather"]');
  if (weather) {
    await page.selectOption('select[aria-label="Weather"]', 'rain').catch(() => {});
    await page.waitForTimeout(2500);
    await shot('62-rain');
    await page.selectOption('select[aria-label="Weather"]', 'clear').catch(() => {});
    await click('button', { text: 'Noon' });
  }
});

await step('UI editor', async () => {
  await click('[role=tab]', { text: 'UI' });
  await page.waitForTimeout(1000);
  if (await page.$('button:has-text("Create screen")')) await click('button', { text: 'Create screen' });
  await page.waitForTimeout(500);
  await click('button', { text: 'button' });
  await click('button', { text: 'label' });
  await page.waitForTimeout(600);
  await shot('63-ui');
});

await step('shader graph', async () => {
  await click('[role=tab]', { text: 'Shader graph' });
  await page.waitForTimeout(1200);
  if (await page.$('button:has-text("Create graph")')) { await click('button', { text: 'Create graph' }); await page.waitForTimeout(1200); }
  await shot('64-shader');
  const nodeCount = await page.evaluate(() => document.querySelectorAll('[data-node-id]').length);
  console.log('     nodes:', nodeCount);
});

await step('script editor', async () => {
  await click('[role=tab]', { text: 'Scene' });
  await page.waitForTimeout(600);
  await click('#nexo-hierarchy [role=treeitem]', { text: 'Emissive Ring' });
  await page.waitForTimeout(400);
  await click('[role=tab]', { text: 'Scripts' });
  await page.waitForTimeout(500);
  if (await page.$('button:has-text("Attach to selection")')) await click('button', { text: 'Attach to selection' });
  await page.waitForTimeout(600);
  await click('[role=tab]', { text: 'Script' });
  await page.waitForTimeout(900);
  const ta = await page.$('textarea[data-script-id]');
  if (!ta) throw new Error('no script textarea');
  await fill('textarea[data-script-id]', "api.log('spin start');\napi.rotate(0, ctx.time * 0.6, 0);");
  await click('button', { text: 'Save' });
  await page.waitForTimeout(500);
  await shot('65-script');
});

await step('terrain', async () => {
  await click('[role=tab]', { text: 'Scene' });
  await page.waitForTimeout(500);
  await click('[role=tab]', { text: 'Console' });
  await fill('input[aria-label="Console command"]', 'add terrain Studio Terrain');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(3500);
  await shot('66-terrain');
  const ok = await page.evaluate(() => window.__nexoEngine.scene.meshes.some(m => m.getTotalVertices() > 5000));
  console.log('     hi-res terrain mesh:', ok);
});

await step('play mode + physics', async () => {
  await click('[data-nexo-action="play"]');
  await page.waitForTimeout(7000);
  await shot('67-play');
  const st = await page.evaluate(() => window.__nexoEngine.physics.getStatus());
  console.log('     physics:', JSON.stringify(st));
  if (st.status !== 'ready') throw new Error('havok not ready: ' + JSON.stringify(st));
  await click('[data-nexo-action="stop"]');
  await page.waitForTimeout(1500);
});

await step('profiler + debugger', async () => {
  await click('[role=tab]', { text: 'Profiler' });
  await page.waitForTimeout(2000);
  await shot('68-profiler');
  await click('[role=tab]', { text: 'Debugger' });
  await page.waitForTimeout(1500);
  await shot('69-debugger');
});

await step('export zip', async () => {
  await click('[data-nexo-action="export"]');
  await page.waitForSelector('button[data-nexo-action="build-web"]', { timeout: 60000 });
  await page.evaluate(() => document.querySelector('button[data-nexo-action="build-web"]').click());
  await page.waitForFunction(() => document.body.textContent.includes('Build ready'), null, { timeout: 180000 });
  await shot('70-export-ready');
  const dlP = page.waitForEvent('download', { timeout: 60000 });
  await click('button', { text: 'Download' });
  const dl = await dlP;
  fs.copyFileSync(await dl.path(), '/home/user/qa/kosmos-export.zip');
  const size = fs.statSync('/home/user/qa/kosmos-export.zip').size;
  console.log('     zip:', dl.suggestedFilename(), (size / 1048576).toFixed(2), 'MB');
  if (size < 500000) throw new Error('zip too small: bundle missing');
});

console.log('errors:', errs.length ? errs.slice(0, 8) : 'none');
await browser.close();
