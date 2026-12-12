import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1440, height: 900 });
const waitFor = (sel, t = 240000) => page.waitForFunction((s) => !!document.querySelector(s), sel, { timeout: t, polling: 500 });
await signInAndCreateProject(page, click, 8000);
await waitFor('.topbar');
await page.evaluate(() => window.__nexoStore?.getState?.().setCenterMode('html'));
await waitFor('[data-testid="html-panel"]', 180000);
const diag = {};
// 1. can the fixture even be fetched from this origin?
diag.fetch = await page.evaluate(async () => {
  const r = await fetch('/qa/fixtures/somudrer-par-ban-realistic-v7.html');
  return { status: r.status, len: (await r.text()).length };
});
// 2. drop
await page.evaluate(async () => {
  const text = await (await fetch('/qa/fixtures/somudrer-par-ban-realistic-v7.html')).text();
  const file = new File([text], 'somudrer-par-ban-realistic-v7.html', { type: 'text/html' });
  const dt = new DataTransfer();
  dt.items.add(file);
  document.querySelector('[data-testid="html-panel"]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
});
await page.waitForTimeout(8000);
diag.afterDrop = await page.evaluate(() => ({
  game: window.__nexoStore.getState().doc.game.htmlGame?.name ?? null,
  bytes: window.__nexoStore.getState().doc.game.htmlGame?.source?.length ?? 0,
  frame: !!document.querySelector('[data-testid="html-frame"]'),
  toast: document.querySelector('.toast, .error-banner, [data-testid="toast"]')?.textContent ?? null,
  running: window.__nexoHtml?.getState?.().running ?? null,
  iframeSrcdoc: document.querySelector('[data-testid="html-frame"]')?.getAttribute('srcdoc')?.length ?? 0,
}));
// 3. if the drop did nothing, upload through the store directly
if (!diag.afterDrop.game) {
  diag.direct = await page.evaluate(async () => {
    const text = await (await fetch('/qa/fixtures/somudrer-par-ban-realistic-v7.html')).text();
    const file = new File([text], 'direct.html', { type: 'text/html' });
    const g = await window.__nexoHtml.getState().upload(file);
    return { uploaded: !!g, bytes: g?.source?.length ?? 0 };
  });
  await page.waitForTimeout(6000);
  diag.afterDirect = await page.evaluate(() => ({
    frame: !!document.querySelector('[data-testid="html-frame"]'),
    running: window.__nexoHtml?.getState?.().running ?? null,
    srcdoc: document.querySelector('[data-testid="html-frame"]')?.getAttribute('srcdoc')?.length ?? 0,
  }));
}
diag.errors = errs.filter((e) => !/favicon|CONTEXT_LOST|Download the React/i.test(e)).slice(0, 5);
console.log(JSON.stringify(diag, null, 1));
await browser.close();
