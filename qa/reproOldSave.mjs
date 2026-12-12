import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

// Hypothesis: a project saved by an OLDER build has no atmosphericSky /
// sunAnchor / sunLux fields. Loading it must not produce a black viewport.
const { page, click, browser, shot } = await setup({ width: 1180, height: 800 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.split('\n')[0].slice(0, 200)));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(6000);

const luma = async () => {
  return page.evaluate(() => {
    const src = document.querySelector('canvas');
    const c = document.createElement('canvas');
    c.width = 48; c.height = 48;
    const ctx = c.getContext('2d');
    ctx.drawImage(src, 0, 0, 48, 48);
    const d = ctx.getImageData(0, 0, 48, 48).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return Number((sum / (d.length / 4)).toFixed(1));
  });
};
const state = () =>
  page.evaluate(() => {
    const e = window.__nexoEngine;
    return {
      envTexture: !!e.scene.environmentTexture,
      skyEnabled: e.environment.atmosphere.isEnabled(),
      env: Object.entries(e.settings.environment)
        .filter(([k]) => ['atmosphericSky', 'sunAnchor', 'sunLux', 'autoExposure'].includes(k))
        .map(([k, v]) => `${k}=${v}`),
    };
  });

console.log('BASELINE luma=', await luma(), JSON.stringify(await state()));

// Simulate an old save's document: strip the fields that did not exist before.
await page.evaluate(() => {
  const st = window.__nexoStore;
  const doc = JSON.parse(JSON.stringify(st.getState().doc));
  for (const key of ['atmosphericSky', 'sunAnchor', 'sunAzimuth', 'sunElevation', 'sunKelvin', 'sunLux', 'hdrEnvironment', 'autoExposure']) {
    delete doc.environment[key];
  }
  // Old ground albedo that made the viewport dark, plus the old dark studio sky.
  const ground = doc.entities.find((e) => e.mesh?.primitive === 'ground');
  if (ground?.material) ground.material.baseColor = [0.088, 0.094, 0.104];
  doc.environment.skybox = 'studio';
  doc.environment.exposure = 0.92;
  st.setState({ doc });
});
await page.waitForTimeout(9000);
console.log('OLD_SAVE luma=', await luma(), JSON.stringify(await state()));
await shot('old-save-black');
await browser.close();
