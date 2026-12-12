/** Hand-over screenshot: WebGPU, a small village staged with the new node kinds. */
import fs from 'node:fs';
import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface','--disable-dev-shm-usage'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERROR', e.message.split('\n')[0].slice(0,200)));
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b=>/create the starter scene/i.test(b.textContent||''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
await p.waitForTimeout(5000);

// Stage a small village: house, trees, rocks, fence, arch, warm low sun.
const placed = await p.evaluate(async () => {
  const st = () => window.__nexoStore.getState();
  st().select(null);
  // Clear the demo props so the village reads on its own.
  const demo = st().doc.entities.filter((e) => /chrome block|ceramic sphere|emissive ring|pedestal/i.test(e.name)).map((e) => e.id);
  if (demo.length) st().deleteEntities(demo);
  const add = (kind, x, z, s = 1, rotY = 0) => {
    const id = st().addEntity(kind, null);
    st().updateEntity(id, { transform: { position: [x, 0, z], scale: [s, s, s], rotation: [0, rotY, 0] } });
    return id;
  };
  const ids = [];
  ids.push(add('house', 0, 0, 1.15, 0.35));
  ids.push(add('house', 7.5, -3.5, 0.9, -0.5));
  ids.push(add('tree', -4.5, -1.5, 1.1, 0));
  ids.push(add('tree', 4.2, 4.5, 0.95, 1.2));
  ids.push(add('pineTree', -7.2, 3.2, 1.0, 0.6));
  ids.push(add('pineTree', 9.5, 4.0, 0.85, -0.9));
  ids.push(add('bush', -3.0, 2.6, 1.0, 0));
  ids.push(add('bush', 5.6, -0.4, 0.85, 2.1));
  ids.push(add('rock', -2.0, -4.4, 1.0, 0.4));
  ids.push(add('rock', 6.4, 6.2, 0.8, -1.1));
  ids.push(add('fence', 1.2, 5.6, 1.0, 0));
  ids.push(add('arch', 3.4, -5.4, 1.0, 0.12));
  ids.push(add('pillar', -6.0, -5.0, 1.0, 0));
  await new Promise(r => setTimeout(r, 1200));
  // Settle the camera on the village centroid.
  const e = window.__nexoEngine;
  const V = e.camera.target.constructor;
  e.camera.setTarget(new V(1.2, 1.5, 0.6));
  e.camera.radius = 30; e.camera.alpha = -1.72; e.camera.beta = 1.08;
  return ids.length;
});
await p.waitForTimeout(30000);
const cdp = await ctx.newCDPSession(p);
const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/home/user/qa/handover-village.png', Buffer.from(data, 'base64'));
// palette shot
await p.evaluate(() => document.querySelector('[data-nexo-action="quick-add"]')?.click());
await p.waitForTimeout(1500);
const { data: d2 } = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/home/user/qa/handover-palette.png', Buffer.from(d2, 'base64'));
console.log('placed', placed, 'health', JSON.stringify(await p.evaluate(()=>window.__nexoEngine.getRenderHealth())));
await b.close();
