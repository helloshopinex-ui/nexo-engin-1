import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

// Multi-shot look check: default view, sunset, night, and a water scene.
const { page, click, browser, shot } = await setup({ width: 1100, height: 760 });
const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error') logs.push(`error: ${m.text().slice(0, 200)}`);
});
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message.slice(0, 200)}`));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(12000);

const stats = async (label) => {
  const s = await page.evaluate(() => {
    const e = window.__nexoEngine;
    return {
      fps: Number(e.scene.getEngine().getFps().toFixed(1)),
      dc: e.scene.getEngine()._drawCalls?.current ?? null,
      env: !!e.scene.environmentTexture,
      sun: Number((e.lighting?.sun?.intensity ?? 0).toFixed(2)),
      exposure: Number((e.postfx?.pipeline?.imageProcessing?.exposure ?? 0).toFixed(2)),
      sky: e.environment?.atmosphere?.getStats?.(),
    };
  });
  console.log(label, JSON.stringify(s));
};
await stats('DEFAULT');
await shot('v-default');

// Lens up a little to include the sky.
await page.evaluate(() => {
  const c = window.__nexoEngine.camera;
  c.beta = 1.38;
  c.radius = 19;
  c.target.y = 2.6;
});
await page.waitForTimeout(6000);
await shot('v-sky');

// Sunset.
await page.evaluate(() => window.__nexoSetEnv?.({ sunAnchor: true, sunElevation: 4, sunAzimuth: 250, timeOfDay: 18.2, fogDensity: 0.004 }));
await page.waitForTimeout(8000);
await stats('SUNSET');
await shot('v-sunset');

// Night.
await page.evaluate(() => window.__nexoSetEnv?.({ sunElevation: -18, timeOfDay: 23.5 }));
await page.waitForTimeout(8000);
await stats('NIGHT');
await shot('v-night');

console.log('LOGS', JSON.stringify(logs.slice(0, 10), null, 1));
await browser.close();
