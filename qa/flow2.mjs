import { chromium } from 'playwright';
const OUT='/home/user/qa';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
const page = await ctx.newPage();
const errs = [];
page.on('console', m => { if (m.type()==='error') errs.push(m.text().slice(0,200)); });
page.on('pageerror', e => errs.push('PAGEERROR: '+e.message.split('\n')[0]));
const step = async (name, fn) => { try { await fn(); console.log('OK  ', name); } catch (e) { console.log('FAIL', name, '::', e.message.split('\n')[0]); } };
const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png`, timeout: 20000 });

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

await step('console add/select', async () => {
  await page.click('[role=tab]:has-text("Console")');
  await page.fill('input[aria-label="Console command"]', 'add cylinder Agent Cylinder');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(300);
  await page.fill('input[aria-label="Console command"]', 'select agent cylinder');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(400);
  const name = await page.inputValue('#nexo-inspector input[aria-label="Object name"]');
  if (name !== 'Agent Cylinder') throw new Error('got '+name);
});
await step('console stats + bad kind', async () => {
  await page.fill('input[aria-label="Console command"]', 'add banana');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(300);
  const log = await page.textContent('#nexo-console-log');
  if (!log.includes('Unknown object kind')) throw new Error('no validation error');
  await page.fill('input[aria-label="Console command"]', 'stats');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(300);
});

await step('ui editor', async () => {
  await page.click('[role=tab]:has-text("UI")');
  await page.waitForTimeout(600);
  const create = await page.$('button:has-text("Create screen")');
  if (create) await create.click();
  await page.waitForTimeout(300);
  await page.click('button:has-text("button")');
  await page.waitForTimeout(200);
  await page.click('button:has-text("label")');
  await page.waitForTimeout(400);
  await shot('24-ui');
});

await step('shader graph', async () => {
  await page.click('[role=tab]:has-text("Shader graph")');
  await page.waitForTimeout(900);
  const create = await page.$('button:has-text("Create graph")');
  if (create) { await create.click(); await page.waitForTimeout(900); }
  await shot('25-shader');
});

await step('scene+tabs back', async () => {
  await page.click('[role=tab]:has-text("Scene")');
  await page.waitForTimeout(1200);
});

await step('terrain', async () => {
  await page.fill('input[aria-label="Console command"]', 'add terrain Sculpt Me');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(3000);
  const stats = await page.evaluate(() => window.__nexoEngine.perf ? 'ok' : 'no');
  await shot('26-terrain');
});

await step('play mode', async () => {
  await page.click('button[data-nexo-action="play"]');
  await page.waitForTimeout(7000);
  await shot('27-play');
  const st = await page.evaluate(() => window.__nexoEngine.physics.getStatus?.());
  console.log('     physics:', JSON.stringify(st));
  await page.click('button[data-nexo-action="stop"]');
  await page.waitForTimeout(1500);
});

await step('profiler', async () => {
  await page.click('[role=tab]:has-text("Profiler")');
  await page.waitForTimeout(2500);
  await shot('28-profiler');
});

await step('agent bridge', async () => {
  await page.click('[aria-label="Settings"]');
  await page.waitForTimeout(500);
  await page.click('[role=tab]:has-text("AI agent access")');
  await page.waitForTimeout(400);
  await page.fill('#grant-label', 'CI agent');
  await page.click('button:has-text("Issue grant token")');
  await page.waitForTimeout(900);
  const token = await page.inputValue('input[aria-label="Agent grant token"]');
  await shot('29-agents');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const res = await page.evaluate(async (t) => {
    const a = await window.Kosmos.authenticate(t);
    if (!a.ok) return { auth: a.error };
    const list = await window.Kosmos.call('scene.list');
    const added = await window.Kosmos.call('scene.add', { kind: 'torus', name: 'Agent Torus' });
    const del = await window.Kosmos.call('scene.delete', { ids: [added.data?.id] });
    return { auth: 'ok', entities: list.data.length, added: added.status, deleteRequiresConfirm: del.status, nonce: !!del.nonce };
  }, token);
  console.log('     bridge:', JSON.stringify(res));
});

await step('export build', async () => {
  await page.click('button[data-nexo-action="export"]');
  await page.waitForTimeout(600);
  await shot('30-export');
});
console.log('\nerrors:', errs.length ? errs.slice(0,8) : 'none');
await browser.close();
