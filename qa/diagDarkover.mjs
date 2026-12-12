import { chromium } from 'playwright';
const args = ['--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--disable-vulkan-surface','--disable-dev-shm-usage'];
const b = await chromium.launch({ args });
const ctx = await b.newContext({ viewport: { width: 1000, height: 700 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERROR', e.message.split('\n')[0].slice(0,200)));
p.on('console', (m) => { if (m.type() === 'error' || /degrad|exposure|quality/i.test(m.text())) console.log('LOG', m.text().slice(0, 200)); });
await p.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.auth-screen');
await p.evaluate(() => window.__nexoDevSignIn());
await p.waitForSelector('.hub', { timeout: 60000 });
await p.evaluate(() => [...document.querySelectorAll('button')].find(b=>/create the starter scene/i.test(b.textContent||''))?.click());
await p.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
const cdp = await ctx.newCDPSession(p);
for (let i = 0; i < 14; i++) {
  await p.waitForTimeout(5000);
  const s = await p.evaluate(() => {
    const e = window.__nexoEngine;
    const c = document.querySelector('canvas[data-testid="viewport-canvas"]');
    const o = document.createElement('canvas'); o.width = 160; o.height = 110;
    const g = o.getContext('2d');
    let luma = null;
    try { g.drawImage(c, 0, 0, 160, 110); const d = g.getImageData(0, 0, 160, 110).data; let t = 0; for (let k = 0; k < d.length; k += 4) t += 0.2126*d[k]+0.7152*d[k+1]+0.0722*d[k+2]; luma = +(t/(d.length/4)).toFixed(1); } catch {}
    const st = window.__nexoStore.getState();
    const cdpRead = null;
    return {
      luma,
      perf: st.perf ? { fps: st.perf.fps, dc: st.perf.drawCalls } : null,
      health: { f: e.getRenderHealth().frameId, ago: Math.round(e.getRenderHealth().lastFrameAgoMs), restarts: e.getRenderHealth().loopRestarts, disabled: e.getRenderHealth().disabledSteps },
      quality: st.doc.renderer.quality,
      note: st.qualityNote,
      degradations: e.postfx?.getDegradations?.() ?? null,
      sun: e.lighting?.sun ? +e.lighting.sun.intensity.toFixed(2) : null,
      amb: e.scene.lights.map(l => l.name+':'+l.intensity.toFixed(2)),
      meshes: e.scene.meshes.length,
      active: e.scene.getActiveMeshes?.().length ?? null,
      grid: st.gridVisible,
    };
  });
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 300, y: 60, width: 400, height: 300, scale: 1 } });
  const fs = await import('node:fs');
  fs.writeFileSync(`/home/user/qa/darkover-${i}.png`, Buffer.from(data, 'base64'));
  console.log(i, JSON.stringify(s).slice(0, 300));
}
await b.close();
