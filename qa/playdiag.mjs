import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, click, step } = await setup({ width: 1180, height: 740 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(3000);
await step('player fetch', async () => {
  const t0 = Date.now();
  const r = await page.evaluate(async () => {
    const res = await fetch('/player-dist/player.js');
    const len = (await res.arrayBuffer()).byteLength;
    return [res.status, len];
  });
  console.log('    ', r, Date.now() - t0, 'ms');
});
await step('play click', async () => {
  const t0 = Date.now();
  await page.evaluate(() => {
    const b = document.querySelector('[data-nexo-action="play"]');
    b.click();
    window.__clickDone = true;
  });
  console.log('     click dispatched', Date.now() - t0, 'ms');
  await page.waitForTimeout(4000);
  console.log('     after 4s: playing=', await page.evaluate(() => !!document.querySelector('[data-nexo-action="stop"]')), 'cam=', await page.evaluate(() => window.__nexoEngine?.scene?.activeCamera?.name));
});
await browser.close();
