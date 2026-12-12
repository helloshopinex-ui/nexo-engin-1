/**
 * No-login smoke: open the app with a clean profile and confirm the Studio is
 * reachable without signing up or signing in — and that the editor actually runs.
 */
const { chromium } = await import('playwright');
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const log = (...a) => console.log(...a);
try {
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded', timeout: 180000 });
  // 1. no auth wall
  await page.waitForFunction(() => !!document.querySelector('.hub') || !!document.querySelector('.topbar'), undefined, { timeout: 180000, polling: 400 });
  const state = await page.evaluate(() => ({
    hub: !!document.querySelector('.hub'),
    auth: !!document.querySelector('.auth-screen'),
    text: document.body.innerText.slice(0, 160).replace(/\s+/g, ' '),
  }));
  log('landed:', JSON.stringify(state));
  // 2. is a guest session live?
  const session = await page.evaluate(() => {
    const raw = localStorage.getItem('nexo.local-session');
    return raw ? JSON.parse(raw) : null;
  });
  log('local session:', session ? 'present' : 'MISSING');
  // 3. open the studio and run a frame
  const opened = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /starter scene|new scene|create/i.test(b.textContent || ''));
    if (!btn) return false;
    btn.click();
    return true;
  });
  log('opened editor via:', opened);
  await page.waitForFunction(() => !!document.querySelector('canvas[data-testid="viewport-canvas"]'), undefined, { timeout: 180000, polling: 400 });
  await page.waitForTimeout(4000);
  const engine = await page.evaluate(() => {
    const e = window.__nexoEngine;
    const s = window.__nexoStore?.getState?.();
    return { engine: !!e, backend: e?.bootInfo?.backend, entities: s?.doc?.entities?.length, fps: s?.perf?.fps };
  });
  log('engine:', JSON.stringify(engine));
  const shot = await page.screenshot();
  (await import('node:fs')).writeFileSync('/home/user/qa/out/no-login.png', shot);
  log('errors:', JSON.stringify(errs.slice(0, 3)));
} catch (e) {
  log('FAIL', e.message.split('\n')[0]);
  const shot = await page.screenshot().catch(() => null);
  if (shot) (await import('node:fs')).writeFileSync('/home/user/qa/out/no-login-fail.png', shot);
} finally {
  await browser.close();
}
