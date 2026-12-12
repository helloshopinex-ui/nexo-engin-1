import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 880 } })).newPage();
page.on('framenavigated', f => console.log('NAV', f.url()));
page.on('load', () => console.log('LOAD'));
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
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
console.log('booted, url', page.url());
await page.evaluate(() => { window.__marker = 'before'; });
await page.click('[aria-label="Settings"]', { noWaitAfter: true, timeout: 8000 }).then(()=>console.log('clicked')).catch(e=>console.log('click fail', e.message.split('\n')[0]));
await page.waitForTimeout(1500);
console.log('marker survived:', await page.evaluate(() => window.__marker ?? 'LOST'));
console.log('dialogs:', await page.locator('[role=dialog]').count());
console.log('canvas count:', await page.locator('canvas').count());
await browser.close();
