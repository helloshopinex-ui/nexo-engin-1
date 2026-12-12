import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 880 } })).newPage();
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
if (!(await page.$('text=New project'))) {
  await page.click('text=Create an account');
  await page.fill('#auth-name','QA Studio');
  await page.fill('#auth-email', `qa${Date.now().toString(36)}@studio.com`);
  await page.fill('#auth-password','Sup3rSecret!pass');
  await page.click('button[type=submit]');
  await page.waitForSelector('text=New project');
}
await page.click('text=New project'); await page.waitForTimeout(200);
await page.click('text=Create project');
await page.waitForSelector('canvas[data-testid="viewport-canvas"]');
await page.waitForTimeout(4000);
await page.evaluate(() => {
  const e = window.__nexoEngine;
  window.__frames = 0;
  e.scene.onAfterRenderObservable.add(() => { window.__frames++; });
  window.__perfRenders = 0;
});
const sample = async (label) => {
  const r = await page.evaluate(() => new Promise((res) => {
    const f0 = window.__frames; const t0 = performance.now();
    setTimeout(() => res({ fps_rendered: ((window.__frames - f0) / ((performance.now()-t0)/1000)).toFixed(1), engineFps: window.__nexoEngine.engine.getFps().toFixed(1), connected: window.__nexoEngine.canvas.isConnected }), 3000);
  }));
  console.log(label, JSON.stringify(r));
};
await sample('scene');
await page.click('[role=tab]:has-text("Profiler")');
await page.waitForTimeout(1500);
await sample('profiler');
await page.click('[aria-label="Settings"]');
await page.waitForTimeout(1200);
await sample('settings');
await browser.close();
