import fs from 'node:fs';
import { setup, BASE } from './lib.mjs';

const out = (m) => fs.appendFileSync('/home/user/qa/diagT.log', m + '\n');
const { browser, page, errs } = await setup();
page.on('pageerror', (e) => out('pageerror: ' + e.message.slice(0, 300)));
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.auth-screen', { timeout: 30000 });
out('auth screen up');
const hooked = await page.evaluate(async () => {
  const hook = window.__nexoDevSignIn;
  if (typeof hook !== 'function') return 'no hook';
  try {
    return JSON.stringify(await hook('qa' + Date.now() + '@studio.test', 'QA Studio'));
  } catch (e) {
    return 'hook threw: ' + String(e).slice(0, 300);
  }
});
out('hook: ' + hooked);
await page.waitForTimeout(4000);
out("state: " + JSON.stringify(await page.evaluate(() => ({
  hub: !!document.querySelector('.hub'),
  body: document.body.innerText.replace(/\s+/g, ' ').slice(0, 200),
  authScreen: !!document.querySelector('.auth-screen'),
}))));
out('errors: ' + JSON.stringify(errs.slice(0, 6)).slice(0, 800));
await browser.close();
