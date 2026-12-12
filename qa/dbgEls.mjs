import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1300, height: 850 });
const log = (...a) => console.log(new Date().toISOString().slice(11,19), ...a);
try {
  await signInAndCreateProject(page, click, 6000);
  for (let i = 0; i < 12; i++) {
    const s = await page.evaluate(() => ({
      topbar: !!document.querySelector('.topbar'),
      header: !!document.querySelector('header'),
      tabs: document.querySelectorAll('.tab').length,
      store: !!window.__nexoStore,
      text: document.body.innerText.slice(0, 60).replace(/\s+/g, ' '),
    }));
    log('poll', i, JSON.stringify(s));
    if (s.topbar && s.store) break;
    await page.waitForTimeout(2500);
  }
  log('errs', JSON.stringify(errs.slice(0, 4)));
} catch (e) { log('ERR', e.message.split('\n')[0]); }
await browser.close();
