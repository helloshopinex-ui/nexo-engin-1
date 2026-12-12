import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 880 } });
const page = await ctx.newPage();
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

const cdp = await page.context().newCDPSession(page);
const tryShot = async (label) => {
  const t0 = Date.now();
  try { await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 40 }, ); console.log(label, 'cdp shot ok', Date.now()-t0, 'ms'); }
  catch (e) { console.log(label, 'cdp shot FAIL', Date.now()-t0, 'ms', e.message.split('\n')[0]); }
};
const raf = async (label) => {
  const r = await page.evaluate(() => new Promise((res) => {
    let n = 0; const t0 = performance.now();
    const tick = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(tick); else res(n); };
    requestAnimationFrame(tick);
  }));
  console.log(label, 'rAF/s =', r);
};
await raf('scene');
await tryShot('scene');
await page.click('[role=tab]:has-text("Profiler")');
await page.waitForTimeout(2000);
await raf('profiler');
await tryShot('profiler');
await page.click('[aria-label="Settings"]');
await page.waitForTimeout(800);
await raf('settings');
await tryShot('settings');
await browser.close();
