import fs from 'node:fs';
import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, shot, click, fill, step, errs } = await setup({ width: 1180, height: 740 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(4000);
console.log('play button present:', await page.evaluate(() => !!document.querySelector('[data-nexo-action="play"]')));
const grab = async (name) => {
  await page.waitForTimeout(1500);
  const url = await page.evaluate(() => window.__nexoEngine.screenshot());
  fs.writeFileSync(`/home/user/qa/${name}.png`, Buffer.from(url.split(',')[1], 'base64'));
};
await step('play mode renders', async () => {
  await click('[data-nexo-action="play"]');
  await page.waitForTimeout(6000);
  await shot('80-play');
  await grab('81-play-engine');
  const info = await page.evaluate(() => {
    const e = window.__nexoEngine;
    return { active: e.scene.activeCamera?.name, camPos: e.scene.activeCamera?.position?.asArray?.()?.map(v=>+v.toFixed(2)),
             mode: e.runtime.getMode(), fps: +e.engine.getFps().toFixed(1) };
  });
  console.log('     ', JSON.stringify(info));
});
await step('walk forward', async () => {
  const before = await page.evaluate(() => window.__nexoEngine.runtime.activeCamera().position.asArray().map(v=>+v.toFixed(2)));
  await page.evaluate(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true })); });
  await page.waitForTimeout(3000);
  await page.evaluate(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true })); });
  const after = await page.evaluate(() => window.__nexoEngine.runtime.activeCamera().position.asArray().map(v=>+v.toFixed(2)));
  console.log('     cam before', before, 'after', after);
  await grab('82-play-walk');
});
await step('stop restores editor camera', async () => {
  await click('[data-nexo-action="stop"]');
  await page.waitForTimeout(2500);
  const cam = await page.evaluate(() => window.__nexoEngine.scene.activeCamera?.name);
  console.log('     active camera after stop:', cam);
  if (cam !== 'nexo_editor_camera') throw new Error('editor camera not restored: ' + cam);
  await grab('83-back-to-editor');
});
console.log('errors:', errs.length ? errs.slice(0,5) : 'none');
await browser.close();
