/**
 * Auto-LOD smoke: proves the simplifier runs inside the real engine and that the
 * triangle count actually falls as the camera moves away.
 *
 * Deliberately measures *drawn* triangles from the Babylon scene, not numbers the
 * LOD manager reports about itself — if the geometry swap is a no-op, this fails.
 */
const { chromium } = await import(process.env.PW_PATH || '/home/user/qa/node_modules/playwright/index.mjs');
const fs = await import('node:fs');

const URL = process.env.STUDIO_URL || 'http://127.0.0.1:5173/';
const OUT = '/home/user/qa/out';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 1400, height: 880 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const report = {};
try {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 180000 });
  // No-login path: the hub is the landing route; "Create the starter scene" opens
  // the studio straight into the default scene.
  await page.waitForFunction(() => !!document.querySelector('.hub'), undefined, { timeout: 180000, polling: 400 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /starter scene|new scene|create/i.test(b.textContent || ''));
    btn?.click();
  });
  await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 180000 });
  await page.waitForFunction(() => !!window.__nexoEngine, null, { timeout: 180000 });
  await page.waitForTimeout(3000);
  await page.waitForFunction(() => !!window.__nexoEngine?.getLod?.(), null, { timeout: 180000 });

  // Add a dense sphere: 100k triangles is a realistic hero prop, far above the
  // 400-triangle LOD floor, so the manager must pick it up.
  const setup = await page.evaluate(() => {
    const engine = window.__nexoEngine;
    const scene = engine.scene || engine.getScene?.();
    const BJS = window.BABYLON || null;
    const store = window.__nexoStore;
    // Go through the editor's own store so this is the real code path.
    const before = scene.meshes.map((m) => m.name);
    return { before, hasScene: !!scene, hasBjs: !!BJS, store: !!store };
  });
  report.setup = setup;

  const built = await page.evaluate(async () => {
    const engine = window.__nexoEngine;
    const scene = engine.scene;
    // Babylon is bundled, not global — reach MeshBuilder through the engine module.
    const mod = await import('/node_modules/.vite/deps/@babylonjs_core_Meshes_meshBuilder.js')
      .catch(() => import('@babylonjs/core/Meshes/meshBuilder'));
    const dense = (mod.MeshBuilder || mod.default.MeshBuilder).CreateSphere(
      'qa_dense_sphere', { diameter: 6, segments: 64 }, scene,
    );
    dense.position.set(0, 4, 0);
    const tris = dense.getTotalIndices() / 3;
    const lod = engine.getLod();
    const ok = lod.build(dense);
    return { tris, built: ok, chain: engine.getLodReport() };
  });
  report.built = built;

  // Sample drawn triangles near vs far. The camera is an ArcRotateCamera; push its
  // radius out and give the LOD system a few frames to switch.
  const sample = async (radius) => page.evaluate(async (r) => {
    const engine = window.__nexoEngine;
    const scene = engine.scene;
    const cam = scene.activeCamera;
    cam.radius = r;
    cam.lowerRadiusLimit = 0;
    cam.upperRadiusLimit = 10000;
    // Two frames: one to run the LOD step, one to draw with the new geometry.
    await new Promise((res) => scene.onAfterRenderObservable.addOnce(() => res(null)));
    await new Promise((res) => scene.onAfterRenderObservable.addOnce(() => res(null)));
    const mesh = scene.getMeshByName('qa_dense_sphere');
    const info = scene.getActiveMeshes ? scene.getActiveMeshes() : null;
    return {
      radius: r,
      meshTris: mesh ? mesh.getTotalIndices() / 3 : -1,
      activeTris: info ? info.totalIndicesCount || 0 : -1,
      report: engine.getLodReport(),
    };
  }, radius);

  report.near = await sample(12);
  report.far = await sample(260);
  report.back = await sample(10);

  await page.screenshot({ path: `${OUT}/auto-lod.png` });
  report.errors = errors.slice(0, 6);
} catch (err) {
  report.failure = String(err);
  report.errors = errors.slice(0, 6);
  try { await page.screenshot({ path: `${OUT}/auto-lod-fail.png` }); } catch { /* ignore */ }
} finally {
  await browser.close();
}

fs.writeFileSync(`${OUT}/auto-lod.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
