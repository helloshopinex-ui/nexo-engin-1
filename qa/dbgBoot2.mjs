import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs, cdp } = await setup({ width: 1300, height: 850 });
const log = (...a) => console.log(new Date().toISOString().slice(11,19), ...a);
const dump = async (tag) => log(tag, JSON.stringify(await page.evaluate(() => ({
  url: location.pathname + location.search,
  text: document.body.innerText.replace(/\s+/g,' ').slice(0, 220),
  overlay: document.querySelector('vite-error-overlay') ? 'OVERLAY' : null,
}))));
try {
  await signInAndCreateProject(page, click, 6000);
  await dump('after signin+create');
  await page.waitForTimeout(8000);
  await dump('after 8s');
  log('errs', JSON.stringify(errs.slice(0,5)));
  const fs = await import('node:fs');
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('/tmp/boot.png', Buffer.from(shot.data, 'base64'));
} catch (e) { log('ERR', e.message.split('\n')[0]); }
await browser.close();
