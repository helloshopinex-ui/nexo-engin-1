import fs from 'node:fs';
import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, click } = await setup({ width: 1400, height: 850 });
await signInAndCreateProject(page, click);
await page.waitForTimeout(2000);
const grab = async (name) => {
  await page.waitForTimeout(1800);
  const dataUrl = await page.evaluate(() => window.__nexoEngine.screenshot());
  fs.writeFileSync(`/home/user/qa/${name}.png`, Buffer.from(dataUrl.split(',')[1], 'base64'));
};
await grab('50-engine-default');
await page.evaluate(() => { const e = window.__nexoEngine; e.camera.alpha = -Math.PI/2-0.35; e.camera.beta = 1.12; e.camera.radius = 11; });
await grab('51-engine-tight');
await page.evaluate(() => { const e = window.__nexoEngine; e.camera.alpha = -1.9; e.camera.beta = 1.25; e.camera.radius = 7; });
await grab('52-engine-near');
await browser.close();
