import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1400, height: 900 });
const log = (...a) => console.log(new Date().toISOString().slice(11,19), ...a);
try {
  await signInAndCreateProject(page, click, 6000);
  log('signed in');
  await page.waitForFunction(() => !!document.querySelector('.topbar'), undefined, { timeout: 120000, polling: 500 });
  log('topbar');
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.tab')].map(t=>t.textContent.trim()));
  log('tabs', JSON.stringify(tabs));
  await page.evaluate(() => window.__nexoStore.getState().setCenterMode('blender'));
  log('mode set');
  await page.waitForFunction(() => !!document.querySelector('[data-testid="blender-panel"]'), undefined, { timeout: 120000, polling: 500 });
  log('panel mounted');
  await page.waitForTimeout(5000);
  log('status:', await page.evaluate(() => document.querySelector('[data-testid="blender-status"]')?.textContent));
  const pair = await page.evaluate(async () => {
    const code = await fetch('/api/bridge/pairing', { method:'POST' }).then(r=>r.json());
    const tok = await fetch('/api/bridge/pair', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ code: code.code }) }).then(r=>r.json());
    if (!tok.token) return { error: tok };
    localStorage.setItem('nexo.bridge.token.same-origin', tok.token);
    const s = await fetch('/api/bridge/status', { headers: { Authorization: 'Bearer ' + tok.token } }).then(r=>r.json());
    return { ok: !!tok.token, status: s.bridge, blender: s.blender?.connected };
  });
  log('pair:', JSON.stringify(pair));
  await page.waitForTimeout(7000);
  log('status after pair:', await page.evaluate(() => document.querySelector('[data-testid="blender-status"]')?.textContent));
  const btn = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="blender-inspect"]');
    return b ? { present:true, disabled:b.disabled } : { present:false };
  });
  log('inspect button', JSON.stringify(btn));
  if (btn.present && !btn.disabled) await page.evaluate(() => document.querySelector('[data-testid="blender-inspect"]').click());
  await page.waitForTimeout(12000);
  log('objs', JSON.stringify(await page.evaluate(() => ({
    n: document.querySelectorAll('[data-testid^="blender-obj-"]').length,
    log: document.querySelector('[data-testid="blender-log"]')?.textContent?.slice(0,200),
  }))));
} catch (e) { log('ERR', e.message.split('\n')[0]); }
log('console errors', JSON.stringify(errs.filter(e=>!/favicon|CONTEXT_LOST|vite\/client|react-refresh|WebGL/i.test(e)).slice(0,5)));
await browser.close();
