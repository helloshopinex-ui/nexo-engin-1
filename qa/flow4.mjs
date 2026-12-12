import { chromium } from 'playwright';
import fs from 'node:fs';
const OUT='/home/user/qa';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errs = [];
page.on('console', m => { if (m.type()==='error') errs.push(m.text().slice(0,200)); });
page.on('pageerror', e => errs.push('PAGEERROR: '+e.message.split('\n')[0]));
const cdp = await ctx.newCDPSession(page);
const shot = async (n) => { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${OUT}/${n}.png`, Buffer.from(data,'base64')); };

await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(700);
if (!(await page.$('text=New project'))) {
  await page.click('text=Create an account');
  await page.fill('#auth-name','QA Studio');
  await page.fill('#auth-email', `qa${Date.now().toString(36)}@studio.com`);
  await page.fill('#auth-password','Sup3rSecret!pass');
  await page.click('button[type=submit]');
  await page.waitForSelector('text=New project');
}
await page.click('text=New project'); await page.waitForTimeout(200);
await page.click('text=Create project');
await page.waitForSelector('canvas[data-testid="viewport-canvas"]');
await page.waitForTimeout(4000);

console.log('--- settings escape');
await page.click('[aria-label="Settings"]');
await page.waitForTimeout(600);
await page.click('[role=tab]:has-text("AI agent access")');
await page.waitForTimeout(300);
console.log('dialogs open:', await page.locator('[role=dialog]').count());
await page.click('[aria-label="Close dialog"]').catch((e)=>console.log('close btn fail', e.message.split('\n')[0]));
await page.waitForTimeout(500);
console.log('dialogs after close:', await page.locator('[role=dialog]').count());

console.log('--- export');
await page.click('button[data-nexo-action="export"]', { timeout: 15000 }).then(()=>console.log('export opened')).catch(e=>console.log('export open fail', e.message.split('\n')[0]));
await page.waitForTimeout(800);
await shot('30-export');
await page.click('button[data-nexo-action="build-web"]');
const dl = await page.waitForEvent('download', { timeout: 120000 }).catch(e => { console.log('download fail', e.message.split('\n')[0]); return null; });
if (dl) {
  const p = await dl.path();
  console.log('download:', dl.suggestedFilename(), fs.statSync(p).size);
  fs.copyFileSync(p, `${OUT}/export.zip`);
}
await page.waitForTimeout(1000);
await shot('31-export-done');
console.log('errors:', errs.length ? errs.slice(0,6) : 'none');
await browser.close();
