import { setup, signInAndCreateProject } from './lib.mjs';

const { page, click, browser, shot, errs } = await setup({ width: 1200, height: 800 });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message.slice(0, 200)));
const t0 = Date.now();
try {
  await signInAndCreateProject(page, click, 6000);
  console.log('sign-in OK', Date.now() - t0, 'ms');
} catch (e) {
  console.log('SIGN-IN FAIL', e.message.split('\n')[0]);
  await shot('dbg-signin-fail');
  console.log('url', page.url());
  console.log('body', (await page.evaluate(() => document.body.innerText.slice(0, 300))).replace(/\n/g, ' | '));
  await browser.close();
  process.exit(1);
}
console.log('canvas:', await page.locator('canvas').count());
console.log('engine now:', await page.evaluate(() => {
  const e = window.__nexoEngine;
  return e ? { scene: !!e.scene, meshes: e.scene?.meshes?.length ?? -1, cam: !!e.scene?.activeCamera } : null;
}));
await page.waitForTimeout(15000);
console.log('engine +15s:', await page.evaluate(() => {
  const e = window.__nexoEngine;
  return e ? { meshes: e.scene?.meshes?.length ?? -1 } : null;
}));
console.log('errors:', errs.slice(0, 5));
await shot('dbg-engine');
await browser.close();
