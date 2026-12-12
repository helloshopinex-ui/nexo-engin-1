import { chromium } from 'playwright';
const OUT='/home/user/qa';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
const page = await ctx.newPage();
const errs = [];
page.on('console', m => { if (m.type()==='error') errs.push(m.text().slice(0,200)); });
page.on('pageerror', e => errs.push('PAGEERROR: '+e.message.split('\n')[0]));
const cdp = await ctx.newCDPSession(page);
const step = async (name, fn) => { try { await fn(); console.log('OK  ', name); } catch (e) { console.log('FAIL', name, '::', e.message.split('\n')[0]); } };
const shot = async (n) => { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); const fs = await import('node:fs'); fs.writeFileSync(`${OUT}/${n}.png`, Buffer.from(data, 'base64')); };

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
await page.waitForTimeout(4500);
await shot('20-studio');

await step('console validation + stats', async () => {
  await page.click('[role=tab]:has-text("Console")');
  await page.fill('input[aria-label="Console command"]', 'add banana');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(300);
  const log = await page.textContent('#nexo-console-log');
  if (!log.includes('Unknown object kind')) throw new Error('no validation error');
  await page.fill('input[aria-label="Console command"]', 'add cylinder Agent Cylinder');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(500);
  const has = (await page.textContent('#nexo-console-log')).includes('Agent Cylinder');
  if (!has) throw new Error('rename not logged');
});

await step('agent bridge', async () => {
  await page.click('[aria-label="Settings"]');
  await page.waitForTimeout(700);
  await page.click('[role=tab]:has-text("AI agent access")');
  await page.waitForTimeout(400);
  await page.fill('#grant-label', 'CI agent');
  await page.click('button:has-text("Issue grant token")');
  await page.waitForTimeout(900);
  const token = await page.inputValue('input[aria-label="Agent grant token"]');
  await shot('29-agents');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const res = await page.evaluate(async (t) => {
    const a = await window.Kosmos.authenticate(t);
    if (!a.ok) return { auth: a.error };
    const list = await window.Kosmos.call('scene.list');
    const den = await window.Kosmos.call('project.export');
    const added = await window.Kosmos.call('scene.add', { kind: 'torus', name: 'Agent Torus' });
    const del = await window.Kosmos.call('scene.delete', { ids: [added.data?.id] });
    return { auth: 'ok', entities: list.data.length, added: added.status,
             exportDenied: den.status + ':' + (den.error ?? ''), deleteStatus: del.status, nonce: !!del.nonce };
  }, token);
  console.log('     bridge:', JSON.stringify(res));
  if (res.auth !== 'ok') throw new Error('auth failed: '+res.auth);
  if (res.added !== 'ok') throw new Error('add failed');
  if (res.deleteStatus !== 'pending-confirmation') throw new Error('destructive action not gated: '+res.deleteStatus);
});

await step('export dialog + real download', async () => {
  await page.click('button[data-nexo-action="export"]');
  await page.waitForTimeout(700);
  await shot('30-export');
  await page.click('button:has-text("Build web game")');
  const dl = await page.waitForEvent('download', { timeout: 90000 });
  const path = await dl.path();
  const fs = await import('node:fs');
  const size = fs.statSync(path).size;
  console.log('     download:', dl.suggestedFilename(), size, 'bytes');
  await page.waitForTimeout(1500);
  await shot('31-export-done');
  fs.copyFileSync(path, '/home/user/qa/export.zip');
});

console.log('\nerrors:', errs.length ? errs.slice(0,8) : 'none');
await browser.close();
