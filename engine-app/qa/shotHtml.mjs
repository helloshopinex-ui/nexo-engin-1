/** Evidence only: boot, drop the game, wait until it is really painting, shoot. */
import fs from 'node:fs';
import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, cdp, click } = await setup({ width: 1440, height: 900 });
const waitFor = (sel, t = 420000) => page.waitForFunction((s) => !!document.querySelector(s), sel, { timeout: t, polling: 500 });
await signInAndCreateProject(page, click, 8000);
await waitFor('.topbar');
await page.evaluate(() => window.__nexoStore?.getState?.().setCenterMode('html'));
await waitFor('[data-testid="html-panel"]', 240000);
await page.evaluate(async () => {
  const text = await (await fetch('/qa/fixtures/somudrer-par-ban-realistic-v7.html')).text();
  const file = new File([text], 'somudrer-par-ban-realistic-v7.html', { type: 'text/html' });
  const dt = new DataTransfer();
  dt.items.add(file);
  document.querySelector('[data-testid="html-panel"]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
});
// Ready line ⇒ the game's script ran; then give the compositor time to paint.
await page.waitForFunction(
  () => /ready/i.test(document.querySelector('[data-testid="html-console"]')?.textContent ?? ''),
  undefined,
  { timeout: 420000, polling: 500 },
).catch(() => {});
await page.waitForTimeout(75000);
const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.writeFileSync('/home/user/engine-app/qa/out/x4-evidence.png', Buffer.from(data, 'base64'));
const hud = await page.evaluate(() => document.querySelector('[data-testid="html-console"]')?.textContent?.slice(0, 90));
console.log('shot taken · console:', hud);
await browser.close();
