import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1400, height: 900 });
const log = (...a) => console.log(new Date().toISOString().slice(11,19), ...a);
const snap = () => page.evaluate(() => ({
  topbar: !!document.querySelector('.topbar'),
  tabs: document.querySelectorAll('.tab').length,
  store: !!window.__nexoStore,
  body: document.body.innerText.replace(/\s+/g,' ').slice(0, 90),
}));
try {
  await signInAndCreateProject(page, click, 6000);
  for (let i = 0; i < 10; i++) {
    const s = await snap();
    log('poll', i, JSON.stringify(s));
    if (s.store && s.tabs > 0) break;
    await page.waitForTimeout(3000);
  }
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.tab')].map(t => t.textContent.trim()).filter(t => t === 'Blender'));
  log('blender tab count', tabs.length);
  await page.evaluate(() => { const t = [...document.querySelectorAll('.tab')].find(n => n.textContent.trim() === 'Blender'); t?.click(); });
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(4000);
    const s = await page.evaluate(() => ({ panel: !!document.querySelector('[data-testid="blender-panel"]') }));
    log('panel poll', i, JSON.stringify(s));
    if (s.panel) break;
  }
  await page.waitForTimeout(8000);
  log('status', await page.evaluate(() => document.querySelector('[data-testid="blender-status"]')?.textContent));
  log('version', await page.evaluate(() => document.querySelector('[data-testid="blender-version"]')?.textContent));
  log('errs', JSON.stringify(errs.filter(e=>!/favicon|vite\/client|react-refresh|WebGL|GPU|CONTEXT_LOST/i.test(e)).slice(0,4)));
} catch (e) { log('ERR', e.message.split('\n')[0]); }
await browser.close();
