import { setup } from './lib.mjs';
const { browser, page, shot, click, errs } = await setup({ width: 1400, height: 880 });
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await click('button', { text: 'Create account' });
await page.waitForSelector('#auth-name');
await page.fill('#auth-name', 'QA Studio');
await page.fill('#auth-email', `qa${Date.now().toString(36)}@studio.com`);
await page.fill('#auth-password', 'Sup3rSecret!pass');
await click('button[type=submit]');
await page.waitForSelector('.hub', { timeout: 15000 });
// create the starter project directly through the store-backed hub button
await click('button', { text: 'Create the starter scene' });
await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 40000 });
await page.waitForTimeout(9000);
await shot('p3-editor');
const info = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const st = window.__nexoState;
  return {
    engine: !!e,
    backend: e?.bootInfo?.backend ?? null,
    meshes: e?.scene?.meshes?.length ?? null,
    cam: e?.camera ? [e.camera.position.x.toFixed(2), e.camera.position.y.toFixed(2), e.camera.position.z.toFixed(2)] : null,
    treeitems: document.querySelectorAll('#nexo-hierarchy [role=treeitem]').length,
    inspectorName: document.querySelector('#nexo-inspector input[aria-label="Object name"]')?.value ?? null,
    canvasBox: (() => { const c = document.querySelector('canvas'); const r = c?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null; })(),
    fps: window.__nexoEngine?.perf?.getFps?.() ?? null,
  };
});
console.log(JSON.stringify(info, null, 1));
console.log('errors:', errs.slice(0, 10));
await browser.close();
