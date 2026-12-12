import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, shot, click } = await setup({ width: 1400, height: 850 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(1500);
await page.evaluate(() => { const e = window.__nexoEngine; e.camera.alpha = -Math.PI/2-0.35; e.camera.beta = 1.12; e.camera.radius = 11; });
// Turn ground into a mirror to prove IBL reflection works.
await page.evaluate(() => {
  const e = window.__nexoEngine;
  const g = e.scene.meshes.find(m => m.name === 'mesh_ent_ground');
  g.material.metallic = 1; g.material.roughness = 0.05; g.material.albedoColor.set(0.9, 0.9, 0.9);
});
await page.waitForTimeout(2500);
await shot('40-mirror-ground');
// And a chrome sphere with roughness 0
await page.evaluate(() => {
  const e = window.__nexoEngine;
  const s = e.scene.meshes.find(m => m.name.includes('Ceramic') ) ?? null;
  e.scene.meshes.filter(m=>m.material && m.material.metallic !== undefined).forEach(m => { if (m.name !== 'mesh_ent_ground') { m.material.roughness = 0.03; m.material.metallic = 1; } });
});
await page.waitForTimeout(2500);
await shot('41-mirror-all');
await browser.close();
