import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, shot, click } = await setup({ width: 1400, height: 850 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(1500);
const r = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const ground = e.scene.meshes.find(m => m.name.includes('Ground'));
  const wall = e.scene.meshes.find(m => m.metadata?.nexoEntityId && m.name.includes('Backdrop'));
  const g = ground?.material;
  return {
    groundName: ground?.name,
    groundAlbedo: g?.albedoColor ? [g.albedoColor.r.toFixed(3), g.albedoColor.g.toFixed(3), g.albedoColor.b.toFixed(3)] : null,
    groundClass: g?.getClassName?.(),
    metallic: g?.metallic, rough: g?.roughness,
    fogMode: e.scene.fogMode, fogDensity: e.scene.fogDensity,
    fogColor: e.scene.fogColor?.asArray?.(),
    clear: e.scene.clearColor?.asArray?.(),
    envIntensity: e.scene.environmentIntensity,
    ambientColor: e.scene.ambientColor?.asArray?.(),
    sky: e.scene.meshes.filter(m=>m.name.includes('sky')).map(m=>[m.name, m.material?.emissiveColor?.asArray?.(), m.isEnabled()]),
    imgProc: { exposure: e.scene.imageProcessingConfiguration.exposure, contrast: e.scene.imageProcessingConfiguration.contrast, vignette: e.scene.imageProcessingConfiguration.vignetteEnabled },
    wallFound: !!wall,
  };
});
console.log(JSON.stringify(r, null, 1));
await browser.close();
