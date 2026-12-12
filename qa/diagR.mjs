import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const log = (m) => fs.appendFileSync('/home/user/qa/diagR.log', m + '\n');
const server = spawn('python3', ['-m', 'http.server', '8098', '--bind', '127.0.0.1'], { cwd: '/home/user/qa/export-run', stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('requestfailed', (r) => log('requestfailed ' + r.url().slice(-60) + ' ' + (r.failure()?.errorText ?? '')));
page.on('response', (r) => { if (r.status() >= 400) log(`HTTP ${r.status()} ${r.url().slice(-70)}`); });
page.on('console', (m) => log(`console[${m.type()}] ${m.text().slice(0, 300)}`));
page.on('pageerror', (e) => log('pageerror ' + (e.stack || e.message).slice(0, 600)));

await page.goto('http://127.0.0.1:8098/', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(4000);
  const st = await page.evaluate(() => ({
    err: document.getElementById('err')?.textContent,
    errShown: document.getElementById('err')?.style.display,
    loading: document.getElementById('loading')?.textContent,
    hidden: document.getElementById('loading')?.classList.contains('hidden'),
    player: !!window.__KOSMOS_PLAYER__,
    canvas: (() => { const c = document.querySelector('canvas'); return c ? `${c.width}x${c.height}` : null; })(),
  }));
  log(`${(i + 1) * 4}s ` + JSON.stringify(st));
}
await browser.close();
server.kill();
