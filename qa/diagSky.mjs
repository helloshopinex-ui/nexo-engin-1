import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser, shot } = await setup({ width: 900, height: 640 });
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(9000);
const out = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const atm = e.environment.atmosphere;
  const cube = atm.cube;
  const baked = atm.baked;
  // Sample a few radiance values: zenith face 'py' is face index 2.
  const size = atm.size;
  const sample = (face, u, v) => {
    const idx = (face * size * size + (v * size + u)) * 4;
    return [baked[idx], baked[idx + 1], baked[idx + 2]];
  };
  const halfToFloat = (h) => {
    const s = (h & 0x8000) ? -1 : 1;
    const ex = (h >> 10) & 0x1f;
    const m = h & 0x3ff;
    if (ex === 0) return s * Math.pow(2, -14) * (m / 1024);
    if (ex === 31) return m ? NaN : s * Infinity;
    return s * Math.pow(2, ex - 15) * (1 + m / 1024);
  };
  const dec = (t) => t.map(halfToFloat).map((v) => Number(v.toFixed(3)));
  return {
    size,
    ready: cube?.isReady?.(),
    cubeW: cube?.getSize?.(),
    zenith: dec(sample(2, size >> 1, 2)),
    above: dec(sample(4, size >> 1, size >> 3)),
    mid: dec(sample(4, size >> 1, size >> 2)),
    nearHorizon: dec(sample(4, size >> 1, size >> 1)),
    below: dec(sample(3, size >> 1, size >> 1)),
    matSampler: !!e.environment.atmosphere.material?.getEffect?.()?.getUniform?.(),
    domeMat: e.scene.getMeshByName('__nexo_atmosphere')?.material?.name,
    clear: e.scene.clearColor?.asArray?.().map((v) => Number(v.toFixed(2))),
  };
});
console.log('SKY', JSON.stringify(out, null, 1));
await shot('sky-debug');
await browser.close();
