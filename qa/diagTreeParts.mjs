import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface','--disable-dev-shm-usage'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 1000, height: 700 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERROR', e.message.split('\n')[0].slice(0,200)));
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b=>/create the starter scene/i.test(b.textContent||''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
await p.waitForTimeout(4000);
const out = await p.evaluate(async () => {
  const st = window.__nexoStore.getState();
  st.select(null);
  const id = st.addEntity('tree', null);
  await new Promise(r => setTimeout(r, 2500));
  const e = window.__nexoEngine;
  const parts = e.sync.descendantMeshes(id).map(m => ({
    name: m.name, vis: m.isVisible, visb: +m.visibility.toFixed(2), active: e.scene.isActiveMesh(m),
    pos: m.getAbsolutePosition().asArray().map(v => +v.toFixed(2)),
    scale: m.scaling.asArray().map(v => +v.toFixed(2)),
    verts: m.getTotalVertices(), mat: m.material?.name, alpha: m.material?.alpha,
    enabled: m.isEnabled(), parentChain: (() => { const c=[]; let n=m.parent; while(n){c.push(n.name); n=n.parent;} return c; })(),
  }));
  const lights = e.scene.lights.map(l => ({ n: l.name, i: +l.intensity.toFixed(2), enabled: l.isEnabled() }));
  return { id, parts, lights, env: { sun: window.__nexoStore.getState().doc.environment.sunElevation, exp: window.__nexoStore.getState().doc.environment.exposure } };
});
console.log(JSON.stringify(out, null, 1).slice(0, 3000));
await b.close();
