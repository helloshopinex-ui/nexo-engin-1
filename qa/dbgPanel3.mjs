import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1400, height: 900 });
const log = (...a) => console.log(new Date().toISOString().slice(11,19), ...a);
try {
  await signInAndCreateProject(page, click, 6000);
  await page.waitForTimeout(3000);
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.tab')].map(t => t.textContent.trim()));
  log('tabs', JSON.stringify(tabs.slice(0, 12)));
  // click the real Blender tab
  const clicked = await page.evaluate(() => {
    const t = [...document.querySelectorAll('.tab')].find((n) => n.textContent.trim() === 'Blender');
    if (!t) return 'no-tab';
    t.click();
    return 'clicked';
  });
  log('click', clicked);
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(2500);
    const s = await page.evaluate(() => ({
      panel: !!document.querySelector('[data-testid="blender-panel"]'),
      centerMode: window.__nexoStore.getState().centerMode,
      centreText: document.querySelector('.center-area')?.innerText.slice(0, 120).replace(/\s+/g,' '),
      status: document.querySelector('[data-testid="blender-status"]')?.textContent ?? null,
    }));
    log('poll', i, JSON.stringify(s));
    if (s.panel) break;
  }
  log('errs', JSON.stringify(errs.filter(e=>!/favicon|vite\/client|react-refresh|WebGL|GPU/i.test(e)).slice(0,4)));
} catch (e) { log('ERR', e.message.split('\n')[0]); }
await browser.close();
