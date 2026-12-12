import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, shot, click } = await setup({ width: 1000, height: 640 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(1200);
await page.evaluate(() => { const e = window.__nexoEngine; e.camera.alpha = -Math.PI/2-0.35; e.camera.beta = 1.12; e.camera.radius = 11; });
const set = async (label, fn) => {
  await page.evaluate(fn);
  await page.waitForTimeout(2500);
  await shot(label);
  const px = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    const off = document.createElement('canvas'); off.width = c.width; off.height = c.height;
    const ctx = off.getContext('2d'); ctx.drawImage(c, 0, 0);
    const d = ctx.getImageData(Math.floor(c.width*0.5), Math.floor(c.height*0.85), 1, 1).data;
    return [d[0], d[1], d[2]];
  });
  console.log(label, 'ground px', px);
};
await set('s0-base', () => {});
await set('s1-noambient', () => { const e = window.__nexoEngine; e.lighting.ambient.setEnabled(false); });
await set('s2-nosun', () => { const e = window.__nexoEngine; e.lighting.sun.setEnabled(false); });
await set('s3-noenv', () => { const e = window.__nexoEngine; e.scene.environmentTexture = null; e.scene.ambientColor.set(0,0,0); });
await set('s4-sun-back', () => { const e = window.__nexoEngine; e.lighting.sun.setEnabled(true); e.lighting.sun.intensity = 3.1; });
await browser.close();
