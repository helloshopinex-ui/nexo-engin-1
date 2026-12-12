import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const out = (m) => fs.appendFileSync('/home/user/qa/diagQ.log', m + '\n');
const { browser, page, click } = await setup();
page.on('pageerror', (e) => out('pageerror: ' + e.message.slice(0, 300)));
page.on('download', (d) => out('download ' + d.suggestedFilename()));
await signInAndCreateProject(page, click);
await waitForEngine(page);
await page.evaluate(() => document.querySelector('[data-nexo-action="export"]')?.click());
await page.waitForSelector('[data-nexo-action="build-web"]', { timeout: 30000 });
out('dialog open, btn disabled=' + await page.evaluate(() => document.querySelector('[data-nexo-action="build-web"]')?.disabled));
await page.evaluate(() => document.querySelector('[data-nexo-action="build-web"]')?.click());
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(1500);
  const st = await page.evaluate(() => {
    const b = document.querySelector('[data-nexo-action="build-web"]');
    return {
      exists: !!b,
      disabled: b?.disabled,
      result: !!document.querySelector('[data-export-result]'),
      modal: (document.querySelector('.modal')?.innerText || 'NO MODAL').replace(/\s+/g, ' ').slice(0, 150),
    };
  });
  out(`${(i + 1) * 1.5}s ` + JSON.stringify(st));
}
await browser.close();
