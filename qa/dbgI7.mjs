import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser, errs } = await setup({ width: 1024, height: 700 });
page.on('console', (m) => {
  const t = m.text();
  if (/model load|GLTF|glTF|nexo\]|SceneLoader|Loading/i.test(t)) console.log('[console]', m.type(), t.slice(0, 300));
});
page.on('requestfailed', (r) => console.log('[reqfail]', r.url().slice(-50), r.failure()?.errorText));
page.on('response', (r) => {
  if (r.url().includes('blender/file')) console.log('[glb response]', r.status(), r.url().slice(-40));
});
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
console.log('engine up');

const out = await page.evaluate(async () => {
  const { useEditor } = await import('/src/state/editorStore.ts');
  const { createEntity } = await import('/src/engine/factories.ts');
  const e = createEntity('model', {
    name: 'Probe House',
    mesh: { enabled: true, primitive: 'model', castShadow: true, receiveShadow: true, modelUrl: '/api/ai/blender/file/qa-house.glb' },
  });
  useEditor.getState().update('probe', (doc) => {
    doc.entities.push(e);
  });
  return { id: e.id };
});
console.log('entity added', out.id);

for (let i = 0; i < 15; i++) {
  await page.waitForTimeout(2000);
  const st = await page.evaluate(() => {
    const engine = window.__nexoEngine;
    const sync = engine.sync ?? engine.sceneSync ?? null;
    return {
      meshes: engine.scene.meshes.length,
      names: engine.scene.meshes.map((m) => m.name).slice(-6),
      loaded: sync && sync.loadedModels ? Array.from(sync.loadedModels.entries()) : null,
      err: sync ? sync.lastModelError : null,
    };
  }).catch((e) => ({ error: String(e) }));
  console.log(`+${(i + 1) * 2}s`, JSON.stringify(st).slice(0, 400));
  if (st.loaded && st.loaded.length) break;
}
console.log('page errors:', errs.slice(0, 5));
await browser.close();
