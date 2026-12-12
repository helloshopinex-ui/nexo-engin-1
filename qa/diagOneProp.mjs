import fs from 'node:fs';
import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface','--disable-dev-shm-usage'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b=>/create the starter scene/i.test(b.textContent||''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
await p.waitForTimeout(4000);
const kind = process.argv[2] || 'tree';
const id = await p.evaluate((k) => {
  const st = window.__nexoStore.getState();
  const demo = st.doc.entities.filter(e => /chrome block|ceramic sphere|emissive ring|pedestal/i.test(e.name)).map(e => e.id);
  if (demo.length) st.deleteEntities(demo);
  st.select(null);
  const id = window.__nexoStore.getState().addEntity(k, null);
  window.__nexoStore.getState().updateEntity(id, { transform: { position: [0, 0, 0] } });
  return id;
}, kind);
await p.waitForTimeout(3000);
await p.evaluate((id) => { const e = window.__nexoEngine; e.frameEntity(id, true); }, id);
await p.waitForTimeout(9000);
const health = await p.evaluate(() => {
  const e = window.__nexoEngine;
  const env = window.__nexoStore.getState().doc.environment;
  return {
    ...e.getRenderHealth(),
    sun: e.lighting?.sun ? { i: +e.lighting.sun.intensity.toFixed(2), dir: e.lighting.sun.direction.asArray().map(v=>+v.toFixed(2)) } : null,
    ambient: e.scene.lights.map(l => l.name + ':' + l.intensity.toFixed(2)),
    exposure: e.postfx?.getExposure?.() ?? null,
    timeOfDay: env.timeOfDay, weather: env.weather, sunElevation: env.sunElevation,
    ground: window.__nexoStore.getState().doc.entities.filter(x=>x.mesh.primitive==='ground').map(x=>x.name),
  };
});
const stats = await p.evaluate((id) => {
  const e = window.__nexoEngine;
  const parts = e.sync.descendantMeshes(id);
  let min=[1e9,1e9,1e9], max=[-1e9,-1e9,-1e9];
  for (const m of parts) { const bb = m.getBoundingInfo().boundingBox; min = min.map((v,i)=>Math.min(v, bb.minimumWorld.asArray()[i])); max = max.map((v,i)=>Math.max(v, bb.maximumWorld.asArray()[i])); }
  return { parts: parts.length, min: min.map(v=>+v.toFixed(2)), max: max.map(v=>+v.toFixed(2)), radius: +e.camera.radius.toFixed(2), target: e.camera.target.asArray().map(v=>+v.toFixed(2)) };
}, id);
console.log(JSON.stringify(stats), 'health', JSON.stringify(health));
const cdp = await ctx.newCDPSession(p);
for (const [i, wait] of [[1, 0], [2, 6000], [3, 6000]]) {
  await p.waitForTimeout(wait);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`/home/user/qa/one-${kind}-${i}.png`, Buffer.from(data, 'base64'));
  const luma = await p.evaluate(() => {
    const c = document.querySelector('canvas[data-testid="viewport-canvas"]');
    const o = document.createElement('canvas'); o.width = 200; o.height = 140;
    const g = o.getContext('2d'); g.drawImage(c, 0, 0, 200, 140);
    const d = g.getImageData(0, 0, 200, 140).data;
    let s = 0; for (let k = 0; k < d.length; k += 4) s += 0.2126*d[k] + 0.7152*d[k+1] + 0.0722*d[k+2];
    return +(s / (d.length / 4)).toFixed(1);
  });
  console.log('luma', i, luma);
}
await b.close();
