import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser, shot } = await setup({ width: 1100, height: 760 });
const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text().slice(0, 160)}`);
});
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message.slice(0, 160)}`));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(8000);

const probe = () =>
  page.evaluate(() => {
    const e = window.__nexoEngine;
    const eng = e.scene.getEngine();
    return {
      fps: Number(eng.getFps().toFixed(1)),
      dc: eng._drawCalls?.current ?? null,
      env: !!e.scene.environmentTexture,
      envI: e.scene.environmentIntensity,
      sunI: Number((e.lighting?.sun?.intensity ?? 0).toFixed(2)),
      ambI: Number((e.lighting?.ambient?.intensity ?? 0).toFixed(2)),
      exposure: Number((e.postfx?.pipeline?.imageProcessing?.exposure ?? 0).toFixed(2)),
      sky: e.environment?.atmosphere?.getStats?.(),
    };
  });

// A 3/4 view with sky in frame.
await page.evaluate(() => {
  const c = window.__nexoEngine.camera;
  c.alpha = -1.15;
  c.beta = 1.19;
  c.radius = 17;
  c.setTarget(new (window.BABYLON?.Vector3 ?? Object)());
});
await page.evaluate(() => {
  const e = window.__nexoEngine;
  e.camera.target.x = 0.5; e.camera.target.y = 2.2; e.camera.target.z = 0.2;
});
await page.waitForTimeout(7000);
console.log('BASE', JSON.stringify(await probe()));
await shot('look-wide');

const toggle = async (label, patch) => {
  await page.evaluate((p) => {
    window.__nexoEngine.settings; // touch
    const store = window.__nexoStore;
    if (store) store.getState().updateEnvironment(p);
  }, patch);
  await page.waitForTimeout(6000);
  console.log(label, JSON.stringify(await probe()));
};

// Feature cost isolation.
await toggle('NO_SSAO', { ssao: false });
await toggle('NO_SSAO_NO_BLOOM', { ssao: false, bloom: false });
await toggle('NO_SSAO_NO_BLOOM_NO_TAA', { ssao: false, bloom: false, sharpen: false });
await shot('look-no-ssao');
console.log('LOGS', JSON.stringify(logs.slice(0, 10), null, 1));
await browser.close();
