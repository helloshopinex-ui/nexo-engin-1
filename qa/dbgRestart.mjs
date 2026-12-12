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
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 }).catch(()=>{});
await p.waitForTimeout(5000);
// Baseline: no churn, watch for 20 s.
const base = await p.evaluate(async () => {
  const e = window.__nexoEngine;
  const h0 = e.getRenderHealth();
  await new Promise(r => setTimeout(r, 20000));
  return { h0: h0.frameId, h1: e.getRenderHealth() };
});
console.log('IDLE', JSON.stringify(base));
console.log('LOG', await p.evaluate(() => window.__nexoStore.getState().console.filter(c=>/render|loop|frame/i.test(c.message)).slice(-6).map(c=>c.message)));
await b.close();
