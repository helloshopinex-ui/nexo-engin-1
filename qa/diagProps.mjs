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
await p.waitForTimeout(5000);
const kinds = ['tree','pineTree','bush','rock','house','arch','pillar','fence','staircase','wedge','pyramid','torusKnot'];
await p.evaluate(async (ks) => {
  const st = window.__nexoStore.getState();
  st.select(null);
  for (const k of ks) { window.__nexoStore.getState().addEntity(k, null); await new Promise(r=>setTimeout(r,150)); }
}, kinds);
await p.waitForTimeout(4000);
await p.evaluate(() => {
  const e = window.__nexoEngine;
  const d = window.__nexoStore.getState().doc;
  const props = d.entities.filter(x => ['tree','pineTree','bush','rock','house','arch','pillar','fence','staircase','wedge','pyramid','torusKnot'].includes(x.mesh.primitive));
  let sx=0, sy=0, sz=0, n=0;
  for (const pr of props) {
    const m = e.sync.getMesh(pr.id);
    if (!m) continue;
    const v = m.getBoundingInfo().boundingBox.centerWorld;
    sx+=v.x; sy+=v.y; sz+=v.z; n++;
  }
  const c = { x: sx/n, y: sy/n, z: sz/n };
  e.camera.setTarget(new (e.camera.target.constructor)(c.x, c.y, c.z));
  e.camera.radius = 11;
  e.camera.alpha = -1.15; e.camera.beta = 1.12;
});
await p.waitForTimeout(6000);
const cdp = await ctx.newCDPSession(p);
const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/home/user/qa/props-gallery.png', Buffer.from(data, 'base64'));
console.log('health', JSON.stringify(await p.evaluate(()=>window.__nexoEngine.getRenderHealth())));
const names = await p.evaluate(() => window.__nexoStore.getState().doc.materials.map(m=>m.name).slice(0,8));
console.log('materials sample', names);
await b.close();
