import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const out = (m) => fs.appendFileSync('/home/user/qa/diagN.log', m + '\n');
const { browser, page, click, errs } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
await page.evaluate(() => document.querySelector('[data-nexo-action="export"]')?.click());
await page.waitForTimeout(2000);
out('modal: ' + await page.evaluate(() => document.querySelector('.modal')?.innerText.replace(/\n/g, ' | ').slice(0, 600)));
out('buttons: ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.modal button')].map(b => b.textContent.trim()))));
await page.evaluate(() => { const b=[...document.querySelectorAll('.modal button')].find(x=>/Export web build|Build|Export/i.test(x.textContent||'')); b&&b.click(); });
for (let i = 0; i < 5; i++) {
  await page.waitForTimeout(3000);
  out(`${i * 3}s modal: ` + await page.evaluate(() => document.querySelector('.modal')?.innerText.replace(/\n/g, ' | ').slice(0, 500)));
}
out('errors: ' + JSON.stringify(errs.slice(0, 6)));
await browser.close();
