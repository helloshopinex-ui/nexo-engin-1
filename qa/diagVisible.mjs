/**
 * Does the viewport actually paint? Boots on WebGPU, adds a tree-shaped group
 * through the store (same path the AI tools use), then measures the real pixels
 * inside the canvas rectangle and checks the camera is aimed at the object.
 */
import fs from 'node:fs';
import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface','--disable-dev-shm-usage'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 1180, height: 780 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERROR', e.message.split('\n')[0].slice(0, 200)));
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b => /create the starter scene/i.test(b.textContent || ''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
await p.waitForTimeout(6000);

const added = await p.evaluate(() => {
  const s = window.__nexoStore.getState();
  const trunk = s.addEntity('cylinder');
  window.__nexoStore.getState().updateEntity(trunk, { name: 'Tree Trunk', transform: { position: [0, 1.2, 0], scale: [0.25, 2.4, 0.25] } });
  const canopy = window.__nexoStore.getState().addEntity('sphere');
  window.__nexoStore.getState().updateEntity(canopy, { name: 'Tree Canopy', parentId: trunk, transform: { position: [0, 1.6, 0], scale: [1.4, 1.4, 1.4] } });
  window.__nexoStore.getState().requestFrame(trunk);
  return { trunk, canopy };
});
await p.waitForTimeout(9000);
const canvas = await p.evaluate(() => {
  const c = document.querySelector('canvas[data-testid="viewport-canvas"]');
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), visible: r.width > 100 };
});
const cdp = await ctx.newCDPSession(p);
const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/home/user/qa/vis-tree.png', Buffer.from(data, 'base64'));
const stats = await p.evaluate(async ({ x, y, width, height }) => {
  const src = document.querySelector('canvas[data-testid="viewport-canvas"]');
  // Copy the WebGPU canvas into a 2D canvas so the pixels can be read back.
  const out = document.createElement('canvas');
  out.width = 320; out.height = 200;
  const g = out.getContext('2d');
  try { g.drawImage(src, 0, 0, out.width, out.height); } catch (e) { return { err: String(e).slice(0, 120) }; }
  const d = g.getImageData(0, 0, out.width, out.height).data;
  let sum = 0, min = 255, max = 0; const buckets = new Set();
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    sum += l; if (l < min) min = l; if (l > max) max = l;
    buckets.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
  }
  const health = window.__nexoEngine.getRenderHealth();
  const meshes = [window.__nexoStore.getState().doc.entities.find(e => e.name === 'Tree Trunk')?.id,
                  window.__nexoStore.getState().doc.entities.find(e => e.name === 'Tree Canopy')?.id]
    .filter(Boolean).map(id => {
      const m = window.__nexoEngine.sync.getMesh(id);
      return m ? { active: window.__nexoEngine.scene.isActiveMesh(m), y: Number(m.getAbsolutePosition().y.toFixed(2)) } : null;
    });
  return {
    rect: { x, y, width, height },
    meanLuma: Number((sum / (d.length / 4)).toFixed(1)), min: Number(min.toFixed(1)), max: Number(max.toFixed(1)),
    distinctColors: buckets.size, health, meshes,
    camTarget: window.__nexoEngine.camera.target.asArray().map(v => Number(v.toFixed(2))),
    camRadius: Number(window.__nexoEngine.camera.radius.toFixed(2)),
  };
}, canvas);
console.log(JSON.stringify({ added, canvas, stats }, null, 1));
await b.close();
