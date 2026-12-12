import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser, shot } = await setup({ width: 1280, height: 820 });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message.slice(0, 200)));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(6000);
const info = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const cam = e.scene.activeCamera;
  return {
    meshes: e.scene.meshes.length,
    camera: { alpha: cam.alpha, beta: cam.beta, radius: cam.radius, target: cam.target?.asArray?.() },
    lights: e.scene.lights.map((l) => `${l.name}:${l.intensity}`),
    fps: e.scene.getEngine().getFps?.toFixed?.(0),
    canvas: [e.scene.getEngine().getRenderWidth(), e.scene.getEngine().getRenderHeight()],
  };
});
console.log('STATE', JSON.stringify(info));
await shot('diag-current-viewport');
await browser.close();
