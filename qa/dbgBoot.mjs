import { setup } from '/home/user/qa/lib.mjs';
const { browser, page, errs, cdp } = await setup({ width: 1200, height: 800 });
await page.waitForTimeout(25000);
const info = await page.evaluate(() => ({
  url: location.href,
  root: document.querySelector('#root')?.children.length ?? -1,
  bodyLen: document.body.innerHTML.length,
  overlay: document.querySelector('vite-error-overlay')?.shadowRoot?.textContent?.slice(0,600) ?? null,
  text: document.body.innerText.slice(0, 300),
  hasStore: !!window.__nexoStore,
}));
console.log(JSON.stringify(info, null, 1));
console.log('ERR', JSON.stringify(errs.slice(0,6)));
const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });

await browser.close();
