import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, shot, click } = await setup({ width: 1400, height: 850 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(2000);
const info = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const doc = window.__nexoState?.doc ?? null;
  const ground = e.scene.meshes.find(m => m.name.includes('Ground'));
  const mat = ground?.material;
  return {
    docGroundColor: doc?.entities?.find(x => x.name === 'Ground')?.material?.baseColor ?? 'no-doc-hook',
    matAlbedo: mat?.albedoColor ? [mat.albedoColor.r, mat.albedoColor.g, mat.albedoColor.b] : null,
    envIntensity: e.scene.environmentIntensity,
    envTexReady: e.scene.environmentTexture?.isReady?.() ?? 'none',
    envTexLevel: e.scene.environmentTexture?.getInternalTexture?.()?.lodGenerationScale ?? 'n/a',
    ambient: e.lighting.ambient.intensity,
    sun: e.lighting.sun.intensity,
    exposure: e.scene.imageProcessingConfiguration.exposure,
    toneMapping: e.scene.imageProcessingConfiguration.toneMappingEnabled,
    skyMatEmissive: e.scene.meshes.find(m=>m.name.includes('sky'))?.material?.emissiveColor?.asArray?.(),
    lights: e.scene.lights.map(l => [l.name, l.intensity]),
  };
});
console.log(JSON.stringify(info, null, 1));
const px = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  const gl = c.getContext('webgl2') ?? null;
  return { w: c.width, h: c.height };
});
console.log(px);
await shot('34-diag');
await browser.close();
