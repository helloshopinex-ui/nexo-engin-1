import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, click } = await setup({ width: 1400, height: 850 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(1500);
const r = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return e.scene.meshes.map(m => ({
    name: m.name, id: m.metadata?.nexoEntityId,
    mat: m.material?.name, cls: m.material?.getClassName?.(),
    albedo: m.material?.albedoColor ? m.material.albedoColor.asArray().map(v=>+v.toFixed(3)) : null,
    metallic: m.material?.metallic, rough: m.material?.roughness,
    vis: m.visibility, scale: m.scaling?.asArray?.()?.map(v=>+v.toFixed(2)),
  }));
});
console.log(JSON.stringify(r, null, 1).slice(0, 4000));
await browser.close();
