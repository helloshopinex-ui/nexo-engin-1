import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface','--disable-dev-shm-usage'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 900, height: 700 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERROR', e.message.split('\n')[0].slice(0,200)));
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b=>/create the starter scene/i.test(b.textContent||''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
await p.waitForTimeout(4000);
for (const kind of ['tree','house','rock','bush','fence']) {
  const out = await p.evaluate(async (k) => {
    const st = window.__nexoStore.getState();
    st.select(null);
    const id = window.__nexoStore.getState().addEntity(k, null);
    // No manual frame request: the store's auto-frame must do it.
    await new Promise(r => setTimeout(r, 4000));
    const e = window.__nexoEngine;
    const parts = e.sync.descendantMeshes(id);
    const box = parts[0]?.getBoundingInfo().boundingBox;
    const center = box ? box.centerWorld : null;
    const cam = e.camera;
    const dist = center ? Math.hypot(cam.position.x-center.x, cam.position.y-center.y, cam.position.z-center.z) : null;
    return { id, parts: parts.length, dist: dist && +dist.toFixed(2), radius: +cam.radius.toFixed(2), onCam: dist ? dist < cam.radius * 2.2 : false };
  }, kind);
  console.log(kind, JSON.stringify(out));
  await p.evaluate((id) => window.__nexoStore.getState().deleteEntities([id]), out.id);
  await p.waitForTimeout(600);
}
await b.close();
