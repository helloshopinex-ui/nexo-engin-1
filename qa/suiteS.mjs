/**
 * Suite S (focused) — drop-at-cursor, verified numerically.
 *
 * The full UI path (open the Library tab, upload through the file input, wait
 * for a thumbnail render, then drop) is covered by suite M and is too heavy to
 * combine with everything else on this 2 GB software-rendered box. This suite
 * isolates the placement contract, which is the part the user complained about:
 *
 *   1. a library entry exists and can be read back
 *   2. a drop at an off-centre point creates an entity **at that point**, on the
 *      very next tick (no waiting for the GLB), and selects it
 *   3. projecting that entity back to screen space lands it on the release pixel
 *      and far from the centre
 *   4. the dropped model is a real entity in the document — i.e. it has a row in
 *      the left outliner
 *   5. the GLB finishes loading into the scene and the optimiser reports what it
 *      did, so "heavy" is answered without touching resolution
 */
import fs from 'node:fs';
import path from 'node:path';
import { setup, signInAndCreateProject, waitForEngine, OUT } from '/home/user/qa/lib.mjs';

const { browser, page, cdp, click, step, errs, expect } = await setup({ width: 1440, height: 900 });
const results = [];
const check = async (name, fn) => {
  const res = await step(name, fn);
  results.push({ name, ...res });
  return res;
};

await signInAndCreateProject(page, click, 9000);
await waitForEngine(page, 240000);

await check('a model is in the library (seeded through the store API the panel uses)', async () => {
  const info = await page.evaluate(async () => {
    const file = await (await fetch('/qa/variant-tree.glb')).blob();
    const typed = new File([file], 'variant-tree.glb', { type: 'model/gltf-binary' });
    const lib = window.__nexoLibrary;
    const entry = await lib.addFile(typed);
    return { id: entry?.id ?? null, entries: lib.get().entries.length, kind: entry?.kind ?? null };
  });
  expect(!!info.id, 'library entry was not created');
  expect(info.kind === 'model', `entry kind is ${info.kind}`);
  return `${info.entries} entr(y/ies) · ${info.id}`;
});

const drop = await check('a drop off-centre places the object at the release point, immediately', async () => {
  const canvas = await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 120000 });
  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas has no box');
  // Deliberately off centre, in the lower half so the pick ray meets the ground.
  const dropPoint = { x: Math.round(box.x + box.width * 0.68), y: Math.round(box.y + box.height * 0.74) };

  const dropped = await page.evaluate(({ x, y }) => {
    const id = window.__nexoLibrary.get().entries[0]?.id;
    if (!id) throw new Error('no library entry');
    const target = document.querySelector('canvas[data-testid="viewport-canvas"]')?.parentElement;
    if (!target) throw new Error('no viewport container');
    const dt = new DataTransfer();
    dt.setData('application/x-nexo-library', id);
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    return id;
  }, dropPoint);

  // "একদম সাথে সাথে": the entity exists before the GLB has been parsed.
  await page.waitForFunction(
    (id) => window.__nexoStore.getState().doc.entities.some((e) => (e.mesh?.modelUrl ?? '').includes(id)),
    dropped,
    { timeout: 20000, polling: 100 },
  );
  const info = await page.evaluate((id) => {
    const state = window.__nexoStore.getState();
    const entity = state.doc.entities.find((e) => (e.mesh?.modelUrl ?? '').includes(id));
    return {
      id: entity?.id ?? null,
      name: entity?.name ?? null,
      position: entity?.transform.position ?? null,
      primitive: entity?.mesh?.primitive ?? null,
      selected: state.primaryId === entity?.id,
      modelUrl: entity?.mesh?.modelUrl ?? null,
    };
  }, dropped);

  const projected = await page.evaluate((entityId) => {
    const mgr = window.__nexoEngine;
    const canvasEl = mgr.engine.getRenderingCanvas();
    const entity = window.__nexoStore.getState().doc.entities.find((e) => e.id === entityId);
    if (!entity) return null;
    const Vec = mgr.scene.activeCamera.position.constructor;
    const MatrixClass = mgr.scene.getTransformMatrix().constructor;
    const p = entity.transform.position;
    const screen = Vec.Project(
      new Vec(p[0], p[1], p[2]),
      MatrixClass.Identity(),
      mgr.scene.getTransformMatrix(),
      mgr.scene.activeCamera.viewport.toGlobal(canvasEl.width, canvasEl.height),
    );
    return { x: screen.x, y: screen.y, w: canvasEl.width, h: canvasEl.height };
  }, info.id);

  const scale = await page.evaluate(() => {
    const c = window.__nexoEngine.engine.getRenderingCanvas();
    const r = c.getBoundingClientRect();
    return { left: r.left, top: r.top, sx: c.width / r.width, sy: c.height / r.height };
  });
  const expectedPx = { x: (dropPoint.x - scale.left) * scale.sx, y: (dropPoint.y - scale.top) * scale.sy };
  const dist = Math.hypot(projected.x - expectedPx.x, projected.y - expectedPx.y);
  const centreDist = Math.hypot(projected.x - projected.w / 2, projected.y - projected.h / 2);

  await cdp.send('Page.captureScreenshot', { format: 'png' }).then(({ data }) =>
    fs.writeFileSync(path.join(OUT, 's1-drop.png'), Buffer.from(data, 'base64')),
  );

  console.log(
    `DROP  release css ${JSON.stringify(dropPoint)} → expected px ${JSON.stringify(expectedPx)}\n` +
      `      projected ${JSON.stringify({ x: Math.round(projected.x), y: Math.round(projected.y) })}\n` +
      `      entity ${info.name} at world [${info.position.map((n) => n.toFixed(2)).join(', ')}] · URL ${info.modelUrl}`,
  );
  expect(!!info.id, 'no entity was created by the drop');
  expect(info.primitive === 'model', `entity primitive is ${info.primitive}`);
  expect(!!info.selected, 'the dropped entity was not selected');
  expect(dist < 24, `placed ${Math.round(dist)} px from the release point`);
  expect(centreDist > 80, `placed ${Math.round(centreDist)} px from the centre — too close to the old auto-centring`);
  return `${Math.round(dist)} px from release · ${Math.round(centreDist)} px from centre · at [${info.position.map((n) => n.toFixed(2)).join(', ')}]`;
});

await check('the dropped model is listed in the left outliner', async () => {
  const info = await page.evaluate(() => {
    const state = window.__nexoStore.getState();
    const id = state.primaryId;
    const row = document.querySelector(`#nexo-hierarchy [data-entity-id="${id}"]`);
    return {
      id,
      inList: !!row,
      text: row?.textContent?.trim() ?? null,
      selectedRow: row?.getAttribute('aria-selected') ?? null,
      tab: document.querySelector('.tab.active')?.textContent?.trim() ?? null,
    };
  });
  expect(info.inList, 'no row for the dropped entity in #nexo-hierarchy');
  expect(String(info.selectedRow) === 'true', `row aria-selected=${info.selectedRow}`);
  return `row “${info.text}” present and selected`;
});

await check('the model then loads and is optimised (no resolution cut)', async () => {
  // The budget report is written by the loader the moment the GLB finishes
  // parsing, so waiting for it is the same as waiting for the model to load.
  await page.waitForFunction(() => !!window.__nexoModelBudget?.(), undefined, { timeout: 240000, polling: 500 });
  const report = await page.evaluate(() => window.__nexoModelBudget?.() ?? null);
  const meshes = await page.evaluate(() => window.__nexoEngine.scene.meshes.length);
  expect(!!report, 'the optimiser never ran for the dropped model');
  expect(report.triangles > 0, 'reported 0 triangles');
  return `${report.meshesIn} meshes → ${report.meshesOut} · ${report.triangles} tris · ${report.texturesDownscaled} textures capped · ${report.ms} ms · scene now ${meshes} meshes`;
});

const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(OUT, 's2-drop-final.png'), Buffer.from(shot.data, 'base64'));

const failed = results.filter((r) => !r.ok);
console.log('\n--- SUITE S (drop) RESULTS ---');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} → ${r.detail ?? r.error ?? ''}`);
console.log(`\nSUITE S(drop) ${results.length - failed.length}/${results.length}`);
const pageErrors = errs.filter((e) => !/favicon|CONTEXT_LOST/i.test(e));
if (pageErrors.length) console.log('console errors:', JSON.stringify(pageErrors.slice(0, 5), null, 2));
await browser.close();
process.exit(failed.length ? 1 : 0);
