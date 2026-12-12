import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
await page.evaluate(() => {
  window.__trace = [];
  const btn = document.querySelector('[data-nexo-action="add-entity"]');
  btn.click();
  const t0 = performance.now();
  const tick = () => {
    const b = document.querySelector('[data-nexo-action="add-entity"]');
    window.__trace.push([Math.round(performance.now() - t0), b?.getAttribute('aria-expanded'), !!b?.parentElement?.querySelector('.card'), b?.parentElement === btn.parentElement]);
    if (performance.now() - t0 < 2500) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
await page.waitForTimeout(3000);
console.log(JSON.stringify(await page.evaluate(() => window.__trace.filter((_, i) => i % 5 === 0).slice(0, 20))));
await browser.close();
