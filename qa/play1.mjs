import { setup } from './lib.mjs';
const { browser, page, click, shot, errs } = await setup({ width: 1400, height: 880 });
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await click('button', { text: 'Create account' });
await page.waitForSelector('#auth-name');
await page.fill('#auth-name', 'QA Studio');
await page.fill('#auth-email', `qa${Date.now().toString(36)}@studio.com`);
await page.fill('#auth-password', 'Sup3rSecret!pass');
await click('button[type=submit]');
await page.waitForSelector('.hub');
await click('button', { text: 'Create the starter scene' });
await page.waitForSelector('canvas[data-testid="viewport-canvas"]');
await page.waitForTimeout(5000);

// fire Play through the DOM without awaiting any in-page work
await page.evaluate(() => setTimeout(() => {
  const btn = document.querySelector('[data-nexo-action="play"]');
  btn && btn.click();
}, 30));
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(2000);
  const s = await page.evaluate(() => {
    const e = window.__nexoEngine;
    return {
      playing: !!document.querySelector('[data-nexo-action="stop"]'),
      active: e?.scene?.activeCamera?.name ?? null,
      pos: e?.scene?.activeCamera ? [e.scene.activeCamera.position.x.toFixed(1), e.scene.activeCamera.position.y.toFixed(1), e.scene.activeCamera.position.z.toFixed(1)] : null,
      fps: e?.perf?.getFps?.()?.toFixed?.(1) ?? null,
      physics: e?.physics?.getStatus?.().status ?? null,
    };
  });
  console.log(i, JSON.stringify(s));
  if (i === 4) await shot('p5-play');
  if (i === 11) await shot('p6-play-late');
}
console.log('errors:', errs.slice(0, 10));
await browser.close();
