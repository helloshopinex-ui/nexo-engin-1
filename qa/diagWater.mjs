import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser, shot } = await setup({ width: 1180, height: 800 });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message.slice(0, 200)));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(6000);

// Lagoon + a few floaters, golden-hour light, camera just above the surface.
await page.evaluate(() => {
  const store = window.__nexoStore;
  const st = store.getState();
  const water = st.addEntity('water');
  st.updateTransform(water, { position: [0, 0.06, 0], scale: [0.6, 1, 0.6] });
  // A lifebuoy (torus) and a crate (box) to float, plus a heavy anchor.
  for (const [kind, name, pos] of [
    ['torus', 'Lifebuoy', [2.2, 0.5, 1.4]],
    ['box', 'Crate', [-2.4, 0.6, 2.0]],
    ['cylinder', 'Pillar', [4.5, 0.7, -3.2]],
  ]) {
    const id = st.addEntity(kind);
    st.renameEntity(id, name);
    st.updateTransform(id, { position: pos });
    st.updateEntity(id, {
      physics: {
        enabled: true, bodyType: 'dynamic', shape: kind === 'torus' ? 'box' : 'box',
        mass: kind === 'cylinder' ? 900 : 40, friction: 0.5, restitution: 0.2,
        linearDamping: 0.15, angularDamping: 0.2, gravityScale: 1,
        halfExtents: [0.5, 0.5, 0.5], isTrigger: false, lockRotation: false,
      },
    });
  }
  st.updateRenderer({ quality: 'medium' });
  window.__nexoSetEnv({
    sunAnchor: true, sunElevation: 9, sunAzimuth: 244, sunKelvin: 3800,
    weather: 'clear', weatherIntensity: 0.15, exposure: 1.05, fogDensity: 0.004,
    bloomWeight: 0.22, bloomThreshold: 1.3,
  });
});
await page.waitForTimeout(16000);
const info = await page.evaluate(() => {
  const e = window.__nexoEngine;
  e.camera.beta = 1.42;
  e.camera.radius = 16;
  e.camera.target.y = 1.1;
  return { water: e.water.getStatus(), fps: Number(e.scene.getEngine().getFps().toFixed(1)) };
});
console.log('WATER', JSON.stringify(info));
await page.waitForTimeout(9000);
await shot('j-water-lagoon');
console.log('FPS', await page.evaluate(() => Number(window.__nexoEngine.scene.getEngine().getFps().toFixed(1))));
await browser.close();
