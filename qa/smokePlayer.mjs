/**
 * Player smoke test — extracts the zip Suite C produced, serves it over http and
 * plays the exported game in a real browser. This is what proves the export is
 * runnable rather than merely well-formed.
 */
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { chromium } from 'playwright';

const OUT = '/home/user/qa';
const DIR = `${OUT}/export-run`;
const PORT = 8099;

fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
execFileSync('unzip', ['-o', `${OUT}/export-build.zip`, '-d', DIR]);

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: DIR, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));

const browser = await chromium.launch({
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });

let status = 'ok';
try {
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('canvas', { timeout: 60000 });
  await page.waitForTimeout(9000);
  const info = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    const gl = c?.getContext('webgl2') || c?.getContext('webgl');
    return {
      canvas: c ? `${c.width}x${c.height}` : null,
      gl: !!gl,
      bodyText: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 220),
      title: document.title,
    };
  });
  const client = await page.context().newCDPSession(page);
  const { data } = await client.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/86-player-export.png`, Buffer.from(data, 'base64'));
  console.log('player:', JSON.stringify(info));
  console.log('errors:', JSON.stringify(errs.slice(0, 5)));
  if (!info.gl) status = 'no webgl context';
  if (errs.length) status = `errors: ${errs.slice(0, 2).join(' / ')}`;
} catch (e) {
  status = 'FAIL ' + e.message.slice(0, 160);
}

await browser.close();
server.kill();
console.log('result:', status);
fs.writeFileSync(`${OUT}/player-smoke.txt`, `status: ${status}\n`);
