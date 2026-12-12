// Diagnoses the photo rebuild: what the trees/sky actually look like in the live scene.
import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from '/home/user/qa/lib.mjs';

const { page, shot, click, errs } = await setup({ width: 1100, height: 720 });
const debugLines = [];
page.on('console', (m) => { if (/dbg-|nexo\]/.test(m.text())) debugLines.push(m.text().slice(0, 200)); });
await signInAndCreateProject(page, click, 8000);
await waitForEngine(page, 120000);
console.log('engine up');

// PPM → PNG in the page (the browser cannot decode PPM).
const buf = fs.readFileSync('/home/user/engine-app/qa/fixtures-photo.ppm');
const png = await page.evaluate(async (bytes) => {
  const arr = new Uint8Array(bytes);
  const text = new TextDecoder().decode(arr.slice(0, 20));
  const parts = text.split('\n');
  const [w, h] = parts[1].split(' ').map(Number);
  const headerLen = parts[0].length + 1 + parts[1].length + 1 + parts[2].length + 1;
  const px = arr.slice(headerLen);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    img.data[i * 4] = px[i * 3];
    img.data[i * 4 + 1] = px[i * 3 + 1];
    img.data[i * 4 + 2] = px[i * 3 + 2];
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}, Array.from(buf));
fs.writeFileSync('/tmp/fixture-photo.png', Buffer.from(png.split(',')[1], 'base64'));

const mode = process.argv[2] ?? 'photo';
const photoPath = process.env.NEXO_PHOTO ?? null;
if (mode === 'photo') {
  await page.waitForFunction(
    () => !!window.__nexoStore?.getState?.().setCenterMode,
    null,
    { timeout: 90000, polling: 300 },
  );
  await page.evaluate(() => window.__nexoStore.getState().setCenterMode('photo'));
  await page.waitForSelector('[data-testid="photo-import"] input[type=file]', { timeout: 120000, state: 'attached' });
  await page.setInputFiles('[data-testid="photo-import"] input[type=file]', photoPath ?? '/tmp/fixture-photo.png', { timeout: 120000, force: true });
  console.log('photo submitted');
  await page.waitForFunction(() => /Grading:/.test(document.body.innerText), null, { timeout: 240000, polling: 1000 });
  console.log('photo pipeline finished');
  await page.waitForTimeout(2000);
  console.log('ELEV', await page.evaluate(() => {
    const g = window.__nexoEngine.scene.meshes.find((m) => m.name === 'mesh_ent_ground');
    const cam = window.__nexoEngine.camera;
    return { ground: g ? g.getBoundingInfo().boundingBox.maximumWorld.asArray() : null, camY: cam.position.y, camZ: cam.position.z };
  }));
  // Freeze the instant after the camera lands, then hide the editor chrome for
  // the composition shot: the final suite M frame is taken the same way.
  await page.waitForTimeout(2500);
  await shot('dbg-photo-raw');
  await page.evaluate(() => window.__nexoStore.getState().setCenterMode('scene'));
  await page.waitForTimeout(4000);
  await page.evaluate(() => {
    for (const sel of ['.toolbar', '.tabs', '.bottom-panel', '.panel.right', '.panel.left', '.statusbar', '.viewport-hud']) {
      document.querySelectorAll(sel).forEach((el) => { el.style.display = 'none'; });
    }
  });
  await page.waitForTimeout(1500);
}

const report = await page.evaluate(() => {
  const scene = window.__nexoEngine.scene;
  const out = [];
  for (const m of scene.meshes) {
    out.push({
      name: m.name,
      enabled: m.isEnabled(),
      y: Math.round(m.getAbsolutePosition().y * 100) / 100,
      z: Math.round(m.getAbsolutePosition().z * 100) / 100,
      mat: m.material ? m.material.name : 'NONE',
      multi: m.material && m.material.subMaterials ? m.material.subMaterials.map((x) => x && x.name) : null,
      sm: (m.subMeshes ?? []).map((s) => ({ i: s.materialIndex, c: s.indexCount })),
    });
  }
  const cam = window.__nexoEngine.camera;
  const doc = window.__nexoStore.getState().doc;
  const camInfo = { pos: cam.position.asArray().map((v) => Math.round(v * 10) / 10), target: cam.target?.asArray?.(), radius: cam.radius, beta: cam.beta, alpha: cam.alpha };
  return {
    meshes: out,
    entities: doc.entities.map((e) => ({ name: e.name, prim: e.mesh?.primitive, vis: e.visible, pos: e.transform.position, terrain: e.terrain ? { n: e.terrain.heights.length, size: e.terrain.size } : null })),
    mats: doc.materials.map((m) => m.name).filter((n) => n.includes(':')),
    camInfo,
    skyLen: (doc.environment.skyImage ?? '').length,
    fog: doc.environment.fogDensity,
  };
});
const sky = await page.evaluate(() => window.__nexoStore.getState().doc.environment.skyImage ?? '');
if (sky) fs.writeFileSync('/tmp/sky.jpg', Buffer.from(sky.split(',')[1], 'base64'));
console.log(JSON.stringify(report, null, 1));
await shot('dbg-photo');
console.log('DBGLINES', debugLines.slice(-25));
console.log('errors', errs.slice(0, 5));
await page.context().browser()?.close();
process.exit(0);
