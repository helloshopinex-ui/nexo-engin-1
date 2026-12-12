import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
const p = await ctx.newPage();
p.on('crash', () => console.log('PAGE CRASH'));
p.on('pageerror', (e) => console.log('PAGEERROR', e.message.split('\n')[0].slice(0,200)));
p.on('console', (m) => { if (m.type()==='error') console.log('ERR', m.text().slice(0,200)); });
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b=>/create the starter scene/i.test(b.textContent||''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 }).catch(()=>{});
await p.evaluate(() => document.querySelector('[data-nexo-action="ai"]')?.click());
await p.waitForTimeout(4000);
await p.evaluate(() => { const s = window.__nexoAI.getState(); s.setAutoVisualReview?.(false); });
// fire and forget
await p.evaluate(() => { window.__aiDone = false; const s = window.__nexoAI.getState(); window.__nexoCtx;
  s.send('add a tree in the middle of the scene', window.__nexoCtx, { approve: true }).finally(()=>{ window.__aiDone = true; }); });
for (let i = 0; i < 90; i++) {
  await p.waitForTimeout(4000);
  const st = await p.evaluate(() => { const s = window.__nexoAI?.getState(); return s ? { phase: s.phase, status: s.statusText, done: window.__aiDone, log: s.log.slice(0,2).map(l=>l.text), msgs: s.messages.length } : null; }).catch(e => ({ err: String(e).slice(0,120) }));
  console.log(i, JSON.stringify(st).slice(0,300));
  if (!st || st.err || st.done) break;
}
await b.close();
