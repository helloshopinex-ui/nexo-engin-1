import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

// Reproduces the reported failure: frame a hierarchy member, then let the AI
// make document changes (like the tree/twin program in the screenshot) and see
// whether the render loop survives.
const { page, click, browser, shot } = await setup({ width: 1180, height: 800 });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.split('\n')[0].slice(0, 200)}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`); });
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(6000);

const probe = async (label) => {
  const s = await page.evaluate(() => {
    const e = window.__nexoEngine;
    if (!e) return { engine: false };
    const before = e.scene.getEngine().frameId;
    return {
      engine: true,
      fps: Number(e.scene.getEngine().getFps?.().toFixed?.(1)),
      frameId: before,
      camTarget: e.camera?.target ? [e.camera.target.x, e.camera.target.y, e.camera.target.z] : null,
      camNaN: e.camera ? [e.camera.radius, e.camera.alpha, e.camera.beta].some((v) => !Number.isFinite(v)) : null,
      selected: window.__nexoStore.getState().primaryId,
    };
  });
  await page.waitForTimeout(3000);
  const after = await page.evaluate(() => {
    const e = window.__nexoEngine;
    return { frameId: e?.scene?.getEngine().frameId, fps: Number(e?.scene?.getEngine().getFps?.().toFixed?.(1)) };
  });
  const alive = after.frameId > s.frameId;
  console.log(`${label}: framesAdvancing=${alive} fps=${after.fps} camNaN=${s.camNaN} target=${JSON.stringify(s.camTarget)}`);
  return { ...s, alive, after };
};

await probe('BOOT');

// 1) Build a mini tree hierarchy exactly like the AI's program did.
const ids = await page.evaluate(() => {
  const st = window.__nexoStore.getState();
  const root = st.addEntity('empty');
  st.renameEntity(root, 'Tree');
  const trunk = st.addEntity('cylinder');
  st.renameEntity(trunk, 'Tree Trunk');
  st.reparentEntity(trunk, root);
  const foliage = st.addEntity('sphere');
  st.renameEntity(foliage, 'Tree Foliage');
  st.reparentEntity(foliage, root);
  st.updateTransform(foliage, { position: [0, 3, 0], scale: [2.6, 2.6, 2.6] });
  st.duplicateEntities([root]);
  return { root, trunk, foliage };
});
await page.waitForTimeout(4000);
await probe('AFTER_TREE');

// 2) Select the root (empty, no mesh) — this is what the harness does via the
//    hierarchy, and what the AI does with scene.select / camera.frame.
await page.evaluate((id) => {
  const st = window.__nexoStore.getState();
  st.select(id);
  window.__nexoEngine.focusObject(id);
}, ids.root);
await page.waitForTimeout(6000);
const framed = await probe('SELECT_EMPTY_ROOT');
await shot('rep-1-select-empty');

// 3) Delete the selected object while it is framed, then frame again.
await page.evaluate((id) => {
  const st = window.__nexoStore.getState();
  st.deleteEntities([id]);
}, ids.root);
await page.waitForTimeout(2500);
await page.evaluate(() => window.dispatchEvent(new CustomEvent('nexo:frame')));
await page.waitForTimeout(4000);
await probe('AFTER_DELETE_FRAMED');
await shot('rep-2-after-delete');

// 4) AI-style rapid fire: many document updates in a burst.
await page.evaluate(() => {
  const st = window.__nexoStore.getState();
  for (let i = 0; i < 12; i++) {
    const id = st.addEntity(i % 2 ? 'box' : 'sphere');
    st.updateTransform(id, { position: [i * 0.7, 1, i * 0.4] });
    st.updateMaterial(id, { metallic: 0.4, roughness: 0.35 });
  }
});
await page.waitForTimeout(6000);
const burst = await probe('AFTER_BURST');
await shot('rep-3-after-burst');

// 5) Water + render-target churn (reflection RTTs) under the same load.
await page.evaluate(() => {
  const st = window.__nexoStore.getState();
  const w = st.addEntity('water');
  st.updateRenderer({ quality: 'low' });
  st.updateRenderer({ quality: 'high' });
  window.__nexoSetEnv({ sunElevation: 30, sunAnchor: true });
});
await page.waitForTimeout(8000);
const water = await probe('AFTER_WATER');
await shot('rep-4-after-water');

console.log('ERRORS', JSON.stringify(errors.slice(0, 8), null, 1));
const verdict = [framed, burst, water].every((r) => r.alive);
console.log(verdict ? 'RENDER LOOP SURVIVED' : 'RENDER LOOP DIED — REPRODUCED');
await browser.close();
