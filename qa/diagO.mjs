import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const out = (m) => fs.appendFileSync('/home/user/qa/diagO.log', m + '\n');
const { browser, page, click, errs } = await setup();
page.on('download', (d) => out('DOWNLOAD ' + d.suggestedFilename()));
page.on('console', (m) => { if (/export|zip|player|error/i.test(m.text())) out('console: ' + m.text().slice(0, 160)); });
await signInAndCreateProject(page, click);
await waitForEngine(page);
await page.evaluate(() => document.querySelector('[data-nexo-action="export"]')?.click());
await page.waitForTimeout(2000);
const clicked = await page.evaluate(() => { const b=[...document.querySelectorAll('.modal button')].find(x=>/Build web game/i.test(x.textContent||'')); b&&b.click(); return !!b; });
out('clicked=' + clicked);
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(5000);
  const t = await page.evaluate(() => document.querySelector('.modal')?.innerText.replace(/\n+/g, ' | ').slice(0, 260) ?? 'NO MODAL');
  out(`${(i+1)*5}s ${t}`);
}
out('errors: ' + JSON.stringify(errs.slice(0, 8)).slice(0, 800));
await browser.close();
