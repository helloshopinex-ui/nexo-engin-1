import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

// Fast single-shot diagnostic: boot, wait for the pipeline to settle, screenshot.
const { page, click, browser, shot } = await setup({ width: 1100, height: 760 });
const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text().slice(0, 220)}`);
});
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message.slice(0, 220)}`));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(20000);
const info = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return {
    fps: Number(e.scene.getEngine().getFps().toFixed(1)),
    scale: e.postfx?.getRenderScale?.(),
    quality: e.settings?.renderer?.quality,
    env: e.scene.environmentTexture?.name || null,
    sky: e.environment?.atmosphere?.getStats?.(),
    sun: { i: Number(e.lighting?.sun?.intensity?.toFixed?.(2)), enabled: e.lighting?.sun?.isEnabled?.() },
    exposure: e.postfx?.pipeline?.imageProcessing?.exposure,
  };
});
console.log('INFO', JSON.stringify(info));
await shot('look-1');
console.log('LOGS', JSON.stringify(logs.slice(0, 12), null, 1));
await browser.close();
