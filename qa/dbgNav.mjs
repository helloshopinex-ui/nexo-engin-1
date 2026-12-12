import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
page.on('requestfailed', (r) => console.log('FAILED', r.url().slice(0, 80), r.failure()?.errorText));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 120)); });
try {
  const t = Date.now();
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  console.log('navigation took', Date.now() - t, 'ms');
  await page.waitForTimeout(8000);
  console.log('root children', await page.evaluate(() => document.querySelector('#root')?.children.length));
} catch (e) { console.log('ERR', e.message.split('\n')[0]); }
await browser.close();
