import fs from 'node:fs';
import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface','--disable-dev-shm-usage'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 1180, height: 780 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERROR', e.message.split('\n')[0].slice(0,200)));
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b=>/create the starter scene/i.test(b.textContent||''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
await p.waitForTimeout(4000);
const cdp = await ctx.newCDPSession(p);
for (const kind of process.argv.slice(2)) {
  const id = await p.evaluate((k) => {
    const st = window.__nexoStore.getState();
    st.select(null);
    const id = window.__nexoStore.getState().addEntity(k, null);
    window.__nexoStore.getState().updateEntity(id, { transform: { position: [0, 0, 0] } });
    window.__nexoStore.getState().requestFrame(id);
    return id;
  }, kind);
  await p.waitForTimeout(5000);
  // settle the camera exactly on the prop
  await p.evaluate((id) => {
    const e = window.__nexoEngine;
    e.frameEntity(id, true);
    e.camera.beta = 1.22; e.camera.alpha = -1.1;
    e.camera.radius = Math.max(3, e.camera.radius * 1.05);
  }, id);
  await p.waitForTimeout(2500);
  const info = await p.evaluate((id) => {
    const e = window.__nexoEngine;
    const parts = e.sync.descendantMeshes(id).map(m => ({ n: m.name.split('_')[0], v: m.getTotalVertices(), mat: m.material?.name, y: +m.getAbsolutePosition().y.toFixed(2) }));
    return { parts };
  }, id);
  console.log(kind, JSON.stringify(info).slice(0, 400));
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`/home/user/qa/prop-${kind}.png`, Buffer.from(data, 'base64'));
  await p.evaluate((id) => window.__nexoStore.getState().deleteEntities([id]), id);
  await p.waitForTimeout(800);
}
await b.close();
