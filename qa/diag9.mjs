import { setup, signInAndCreateProject } from './lib.mjs';
for (const size of [{width:1000,height:640},{width:1500,height:900}]) {
  const S = await setup(size);
  const { browser, page, shot, click } = S;
  await signInAndCreateProject(page, click);
  await page.waitForTimeout(3000);
  const r = await page.evaluate(() => {
    const e = window.__nexoEngine;
    const c = document.querySelector('canvas');
    const rect = c.getBoundingClientRect();
    let px = null;
    try {
      const off = document.createElement('canvas'); off.width = c.width; off.height = c.height;
      const x = off.getContext('2d'); x.drawImage(c, 0, 0);
      px = [...x.getImageData(c.width>>1, Math.floor(c.height*0.9), 1, 1).data];
    } catch (err) { px = 'err ' + err.message; }
    return {
      size: [innerWidth, innerHeight],
      cssBox: [Math.round(rect.width), Math.round(rect.height)],
      attr: [c.width, c.height],
      renderSize: e.engine.getRenderWidth() + 'x' + e.engine.getRenderHeight(),
      hwScale: e.engine.getHardwareScalingLevel(),
      cam: [e.camera.alpha.toFixed(2), e.camera.beta.toFixed(2), e.camera.radius.toFixed(2)],
      active: e.scene.getActiveMeshes().length,
      px,
    };
  });
  console.log(JSON.stringify(r));
  await shot('diag-' + size.width);
  await browser.close();
}
