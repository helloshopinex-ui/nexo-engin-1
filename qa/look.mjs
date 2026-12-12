import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, shot, click } = await setup({ width: 1500, height: 900 });
await signInAndCreateProject(page, click);
await shot('32-look-default');
// frame the hero objects
await page.evaluate(() => {
  const e = window.__nexoEngine;
  e.camera.setTarget?.(new (window.BABYLON?.Vector3 ?? Object)());
});
await page.evaluate(() => {
  const st = window.__nexoEngine;
  const cam = st.camera;
  cam.alpha = -Math.PI / 2 - 0.35; cam.beta = 1.12; cam.radius = 11;
});
await page.waitForTimeout(2500);
await shot('33-look-tighter');
await browser.close();
