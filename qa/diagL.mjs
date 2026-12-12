import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click, step, errs } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
console.log('engine ready');
// agent
const res = await page.evaluate(() => window.Kosmos.call('scene.list'));
console.log('unauth', JSON.stringify(res).slice(0, 100));
// export
const dl = page.waitForEvent('download', { timeout: 45000 }).catch((e) => ({ err: String(e).slice(0, 80) }));
await page.evaluate(() => document.querySelector('[data-nexo-action="export"]')?.click());
await page.waitForTimeout(1500);
console.log('modal open:', await page.evaluate(() => !!document.querySelector('.modal')), 'buttons:', await page.evaluate(() => [...document.querySelectorAll('.modal button')].map(b => b.textContent.trim())));
await page.evaluate(() => { const b=[...document.querySelectorAll('.modal button')].find(x=>/Export web build|Build/i.test(x.textContent||'')); b&&b.click(); });
const d = await dl;
console.log('download:', d && d.err ? d.err : (d ? await d.suggestedFilename() : 'none'));
if (d && !d.err) { await d.saveAs('/home/user/qa/export-build.zip'); console.log('saved', fs.statSync('/home/user/qa/export-build.zip').size); }
console.log('errs', errs.slice(0,5));
await browser.close();
