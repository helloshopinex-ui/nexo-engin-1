import fs from 'node:fs';
import pw from '/home/user/qa/node_modules/playwright/index.js';
const { chromium } = pw;

const svg = fs.readFileSync('/home/user/work/nexo-mark.svg', 'utf8');
const html = `<!doctype html><body style="margin:0;background:#0c0d10;display:flex;gap:20px;padding:20px;align-items:center">
  <div style="color:#ffffff;width:220px;height:220px">${svg}</div>
  <div style="color:#e6ebf5;width:64px;height:64px">${svg}</div>
  <div style="color:#5b6b8a;width:32px;height:32px">${svg}</div>
  <div style="color:#4f9cf9;width:16px;height:16px">${svg}</div>
</body>`;
fs.writeFileSync('/tmp/svgtest.html', html);
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 420, height: 260 }, deviceScaleFactor: 2 });
await page.goto('file:///tmp/svgtest.html');
await page.waitForTimeout(500);
await page.screenshot({ path: '/home/user/work/mark-preview.png' });
await browser.close();
console.log('ok');
