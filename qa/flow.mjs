import { chromium } from 'playwright';
const OUT='/home/user/qa';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
const page = await ctx.newPage();
const errs = [];
page.on('console', m => { if (m.type()==='error') errs.push(m.text()); });
page.on('pageerror', e => errs.push('PAGEERROR: '+e.message));
const step = async (name, fn) => { try { await fn(); console.log('OK  ', name); } catch (e) { console.log('FAIL', name, '::', e.message.split('\n')[0]); } };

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
await page.click('text=New project');
await page.waitForTimeout(200);
await page.click('text=Create project');
await page.waitForSelector('canvas[data-testid="viewport-canvas"]');
await page.waitForTimeout(5000);
await page.screenshot({ path: `${OUT}/20-studio.png` });

// short ID chip
await step('stable short id', async () => {
  await page.click('#nexo-hierarchy [data-entity-name="Chrome Block"]');
  const chip = await page.textContent('#nexo-inspector .chip.mono');
  console.log('     chip:', chip);
  if (!chip || !chip.startsWith('#') || chip.length !== 7) throw new Error('bad chip '+chip);
});

// console commands
await step('console add + select', async () => {
  await page.click('[role=tab]:has-text("Console")');
  await page.fill('input[aria-label="Console command"]', 'add cylinder Agent Cylinder');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(400);
  await page.fill('input[aria-label="Console command"]', 'select agent cylinder');
  await page.press('input[aria-label="Console command"]', 'Enter');
  await page.waitForTimeout(400);
  const name = await page.inputValue('#nexo-inspector input[aria-label="Object name"]');
  console.log('     selected:', name);
  if (name !== 'Agent Cylinder') throw new Error('console select failed: '+name);
});

// undo/redo
await step('undo', async () => {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  const count = await page.$$eval('#nexo-hierarchy [role=treeitem]', e => e.length);
  console.log('     items after undo:', count);
});
await step('redo', async () => {
  await page.keyboard.press('Control+Shift+z');
  await page.waitForTimeout(300);
});

// day/night
await step('time of day', async () => {
  await page.click('[role=tab]:has-text("World")');
  await page.waitForTimeout(300);
  await page.click('button:has-text("Dusk")');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/21-dusk.png` });
});

// weather
await step('rain weather', async () => {
  await page.selectOption('select[aria-label="Weather"]', 'rain');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/22-rain.png` });
  await page.selectOption('select[aria-label="Weather"]', 'clear');
  await page.click('button:has-text("Noon")');
  await page.waitForTimeout(1500);
});

// script editor
await step('script editor', async () => {
  await page.click('[role=tab]:has-text("Script")');
  await page.waitForTimeout(400);
  const has = await page.$('textarea[data-script-id]');
  if (!has) {
    // create a script on an object first
    await page.click('[role=tab]:has-text("Scene")');
    await page.click('#nexo-hierarchy [data-entity-name="Emissive Ring"]');
    await page.click('[role=tab]:has-text("Scripts")');
    await page.click('button:has-text("Attach to selection")');
    await page.click('[role=tab]:has-text("Script")');
    await page.waitForTimeout(600);
  }
  await page.fill('textarea[data-script-id]', "api.log('hello from script');\napi.rotate(ctx.time * 0.4, 0, 0);");
  await page.click('button:has-text("Save")');
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/23-script.png` });
});

// UI editor
await step('ui editor', async () => {
  await page.click('[role=tab]:has-text("UI")');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/24-ui.png` });
});

// shader graph
await step('shader graph', async () => {
  await page.click('[role=tab]:has-text("Shader graph")');
  await page.waitForTimeout(400);
  await page.click('button:has-text("Create graph")');
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/25-shader.png` });
});

// terrain tool
await step('terrain', async () => {
  await page.click('[role=tab]:has-text("Scene")');
  await page.click('button[aria-label="Add object"]');
  await page.click('button:has-text("Terrain")');
  await page.waitForTimeout(2500);
  await page.keyboard.press('t');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/26-terrain.png` });
});

// play mode
await step('play mode', async () => {
  await page.click('button:has-text("Play")');
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${OUT}/27-play.png` });
  const st = await page.evaluate(() => window.__nexoEngine?.physics.getStatus());
  console.log('     physics:', JSON.stringify(st));
  await page.click('button:has-text("Stop")');
  await page.waitForTimeout(1500);
});

// profiler
await step('profiler', async () => {
  await page.click('[role=tab]:has-text("Profiler")');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/28-profiler.png` });
});

// agent bridge
await step('agent bridge', async () => {
  await page.click('[aria-label="Settings"]');
  await page.waitForTimeout(400);
  await page.click('[role=tab]:has-text("AI agent access")');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/29-agents.png` });
  await page.fill('#grant-label', 'CI agent');
  await page.click('button:has-text("Issue grant token")');
  await page.waitForTimeout(800);
  const token = await page.inputValue('input[aria-label="Agent grant token"]');
  console.log('     token len:', token.length);
  await page.keyboard.press('Escape');
  const res = await page.evaluate(async (t) => {
    const a = await window.Kosmos.authenticate(t);
    if (!a.ok) return { auth: a };
    const list = await window.Kosmos.call('scene.list');
    const info = await window.Kosmos.call('project.info');
    return { auth: a.ok, entities: list.data.length, info: info.data.name };
  }, token);
  console.log('     bridge:', JSON.stringify(res));
});

// autosave to IndexedDB
await step('autosave', async () => {
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(1500);
  const saved = await page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('kosmos-engine'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = db.transaction('projects', 'readonly');
    const count = await new Promise((res) => { const r = tx.objectStore('projects').count(); r.onsuccess = () => res(r.result); });
    return count;
  });
  console.log('     projects in IDB:', saved);
  if (!saved) throw new Error('no project persisted');
});

// export dialog (build zip)
await step('export build', async () => {
  await page.click('button[data-nexo-action="export"]');
  await page.waitForTimeout(400);
  await page.click('button:has-text("Build web game")');
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${OUT}/30-export.png` });
  const txt = await page.textContent('.modal');
  if (!txt.includes('Build ready')) throw new Error('export did not complete');
});

console.log('\nconsole errors:', errs.length ? errs.slice(0,10) : 'none');
await browser.close();
