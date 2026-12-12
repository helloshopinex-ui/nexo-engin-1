import { setup } from './lib.mjs';
const { browser, page, click, shot } = await setup({ width: 1200, height: 780 });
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
await page.evaluate(() => {
  window.__qaLog = [];
  const e = window.__nexoEngine;
  const post = e.postfx;
  const names = ['pipeline', 'pipelineReady', 'defaultPipeline', 'defaultReady'];
  for (const n of names) window.__qaLog.push(n + '=' + (post[n] ? (post[n].cameras?.length ?? typeof post[n]) : String(post[n])));
  window.__qaLog.push('sceneCam=' + (e.scene.activeCamera?.name));
  window.__qaLog.push('engCam=' + (e.scene.getEngine().getRenderingCanvas() ? 'canvas' : '-'));
  setTimeout(() => {
    const stop = document.querySelector('[data-nexo-action="play"]');
    stop && stop.click();
  }, 30);
});
await page.waitForTimeout(9000);
const after = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return {
    log: window.__qaLog,
    sceneCam: e.scene.activeCamera?.name,
    postCameras: e.postfx.pipeline ? e.postfx.pipeline.cameras.map(c => c.name) : null,
    defCameras: e.postfx.defaultPipeline ? e.postfx.defaultPipeline.cameras.map(c => c.name) : null,
    camPos: e.scene.activeCamera ? [e.scene.activeCamera.position.x, e.scene.activeCamera.position.y, e.scene.activeCamera.position.z].map(v=>+v.toFixed(2)) : null,
    target: e.scene.activeCamera?.target ? [e.scene.activeCamera.target.x, e.scene.activeCamera.target.y, e.scene.activeCamera.target.z].map(v=>+v.toFixed(2)) : null,
  };
});
console.log(JSON.stringify(after, null, 1));
await shot('p7-play1200');
await browser.close();
