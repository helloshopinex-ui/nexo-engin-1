import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1200, height: 800 });
const waitFor = (sel, t = 240000) => page.waitForFunction((s) => !!document.querySelector(s), sel, { timeout: t, polling: 500 });
await signInAndCreateProject(page, click, 6000);
await waitFor('.topbar');
await page.evaluate(() => window.__nexoStore?.getState?.().setCenterMode('html'));
await waitFor('[data-testid="html-panel"]', 180000);
// Count messages at the page level, before anything is dropped.
await page.evaluate(() => {
  window.__msglog = [];
  window.addEventListener('message', (e) => {
    if (e.data && e.data.__nexo === 'html-game') window.__msglog.push({ kind: e.data.kind, at: Date.now() });
  });
});
await page.evaluate(async () => {
  const text = await (await fetch('/qa/fixtures/somudrer-par-ban-realistic-v7.html')).text();
  const file = new File([text], 'somudrer-par-ban-realistic-v7.html', { type: 'text/html' });
  const dt = new DataTransfer();
  dt.items.add(file);
  document.querySelector('[data-testid="html-panel"]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
});
const samples = [];
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(3000);
  samples.push(await page.evaluate(() => ({
    t: Date.now() % 100000,
    msgs: window.__msglog.length,
    kinds: window.__msglog.slice(-3).map((m) => m.kind),
    storeLines: window.__nexoStore.getState().doc.game.htmlGame ? (window.__neoLines ?? null) : null,
    panel: document.querySelector('[data-testid="html-console"]')?.textContent?.slice(0, 80) ?? null,
    frame: !!document.querySelector('[data-testid="html-frame"]'),
  })));
}
console.log(JSON.stringify(samples, null, 1));
console.log('errs', JSON.stringify(errs.filter((e) => !/favicon|CONTEXT_LOST|vite\/client|react-refresh/i.test(e)).slice(0, 4)));
await browser.close();
