import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser } = await setup({ width: 1200, height: 800 });
page.on('console', (m) => {
  const t = m.text();
  if (/model load|glTF|GLTF|SceneLoader|error|fail/i.test(t)) console.log('[console]', m.type(), t.slice(0, 400));
});
await signInAndCreateProject(page, click, 4000);
await waitForEngine(page, 120000);
console.log('engine up');

const direct = await page.evaluate(async () => {
  const { SceneLoader } = await import('/src/../node_modules/@babylonjs/core/Loading/sceneLoader.js').catch((e) => ({ err: String(e) }));
  if (direct_err(direct)) return direct;
  try {
    const res = await SceneLoader.ImportMeshAsync('', '/api/ai/blender/file/qa-house.glb', '', window.__nexoEngine.scene, undefined, '.glb');
    return { ok: true, meshes: res.meshes.length, names: res.meshes.map((m) => m.name) };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
  function direct_err(x) {
    return x && x.err ? x.err : null;
  }
});
console.log('direct import:', JSON.stringify(direct).slice(0, 600));

const viaSrc = await page.evaluate(async () => {
  const { SceneLoader } = await import('@babylonjs/core/Loading/sceneLoader');
  try {
    const res = await SceneLoader.ImportMeshAsync('', '/api/ai/blender/file/qa-house.glb', '', window.__nexoEngine.scene, undefined, '.glb');
    return { ok: true, meshes: res.meshes.length };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
});
console.log('import via bare specifier:', JSON.stringify(viaSrc).slice(0, 400));
await browser.close();
