import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

// Preview health check: boots the editor exactly like the browser preview and
// proves the WebGL canvas renders a lit frame (not a black rectangle).
const { page, click, browser, shot } = await setup({ width: 1180, height: 800 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.split('\n')[0]));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 160)}`);
});
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(15000);

const state = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const canvas = document.querySelector('canvas');
  const rect = canvas.getBoundingClientRect();
  return {
    backend: e.bootInfo?.backend,
    meshes: e.scene.meshes.length,
    fps: Number(e.scene.getEngine().getFps().toFixed(1)),
    renderer: [e.scene.getEngine().getRenderWidth(), e.scene.getEngine().getRenderHeight()],
    canvasBox: [Math.round(rect.width), Math.round(rect.height)],
    sky: e.environment?.atmosphere?.getStats?.(),
    envTexture: !!e.scene.environmentTexture,
    sun: { intensity: Number(e.lighting.sun.intensity.toFixed(2)), shadows: !!e.lighting.getSunShadows() },
  };
});
console.log('PREVIEW', JSON.stringify(state));

// Prove the frame is lit: sample the canvas centre instead of trusting state.
const luminance = await page.evaluate(() => {
  const src = document.querySelector('canvas');
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.drawImage(src, 0, 0, 64, 64);
  const d = ctx.getImageData(0, 0, 64, 64).data;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    sum += l;
    if (l > max) max = l;
  }
  return { mean: Number((sum / (d.length / 4)).toFixed(1)), max: Number(max.toFixed(1)) };
});
console.log('CANVAS_LUMA', JSON.stringify(luminance));
await shot('preview-health');
console.log('ERRORS', JSON.stringify(errors.slice(0, 5)));
const ok = state.meshes > 5 && luminance.mean > 8 && errors.length === 0;
console.log(ok ? 'PREVIEW OK' : 'PREVIEW DEGRADED');
await browser.close();
process.exit(ok ? 0 : 1);
