import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
page.on('requestfailed', (r) => console.log('FAILED', r.url().slice(0, 70), r.failure()?.errorText));
let reqs = 0;
page.on('request', () => { reqs += 1; });
try {
  const t = Date.now();
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'commit', timeout: 60000 });
  console.log('commit after', Date.now() - t, 'ms');
  await page.waitForTimeout(20000);
  console.log('requests', reqs, 'root children', await page.evaluate(() => document.querySelector('#root')?.children.length ?? -1));
} catch (e) { console.log('ERR', e.message.split('\n')[0]); }
await browser.close();
