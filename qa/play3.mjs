import { setup } from './lib.mjs';
const { browser, page, click } = await setup({ width: 1200, height: 780 });
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await click('button', { text: 'Create account' });
await page.waitForSelector('#auth-name');
await page.fill('#auth-name', 'QA Studio');
await page.fill('#auth-email', `qa${Date.now().toString(36)}@studio.com`);
await page.fill('#auth-password', 'Sup3rSecret!pass');
await click('button[type=submit]');
await page.waitForSelector('.hub');
await click('button', { text: 'Create the starter scene' });
await page.waitForSelector('canvas[data-testid="viewport-canvas"]');
await page.waitForTimeout(4000);
await page.evaluate(() => setTimeout(() => document.querySelector('[data-nexo-action="play"]').click(), 30));
await page.waitForTimeout(7000);
const probe = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const sc = e.scene;
  const cam = sc.activeCamera;
  const c = document.querySelector('canvas');
  const pick = sc.pick(c.clientWidth / 2, c.clientHeight / 2, null, false, cam);
  const meshes = sc.meshes.filter(m => !m.name.startsWith('__nexo')).map(m => ({ n: m.name, en: m.isEnabled(), vis: m.isVisible, pos: [m.position.x, m.position.y, m.position.z].map(v => +v.toFixed(1)) }));
  const lights = sc.lights.map(l => ({ n: l.name, on: l.isEnabled(), i: l.intensity }));
  return {
    picked: pick?.pickedMesh?.name ?? null,
    dist: pick?.distance ? +pick.distance.toFixed(2) : null,
    fogMode: sc.fogMode, fogDensity: sc.fogDensity, fogColor: sc.fogColor?.asArray?.().map(v=>+v.toFixed(2)),
    clear: sc.clearColor?.asArray?.().map(v=>+v.toFixed(2)),
    env: { exposure: sc.imageProcessingConfiguration.exposure, contrast: sc.imageProcessingConfiguration.contrast },
    meshes: meshes.slice(0, 14),
    lights,
    camPos: [cam.position.x, cam.position.y, cam.position.z].map(v=>+v.toFixed(2)),
    camTarget: cam.target ? [cam.target.x, cam.target.y, cam.target.z].map(v=>+v.toFixed(2)) : null,
    camMinZ: cam.minZ, camMaxZ: cam.maxZ, camFov: cam.fov,
    activeMeshes: sc.getActiveMeshes().length,
  };
});
console.log(JSON.stringify(probe, null, 1));
await browser.close();
