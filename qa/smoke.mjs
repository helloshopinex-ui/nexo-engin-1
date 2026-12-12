import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa';
const log = (...a) => console.log('[qa]', ...a);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.screenshot({ path: `${OUT}/01-auth.png` });
log('title:', await page.title());

// Sign up
await page.click('text=Create an account');
const email = `qa${Date.now().toString(36)}@studio.com`;
await page.fill('#auth-name', 'QA Studio');
await page.fill('#auth-email', email);
await page.fill('#auth-password', 'Sup3rSecret!pass');
await page.click('button[type=submit]');
await page.waitForSelector('text=New project', { timeout: 15000 });
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/02-hub.png` });
log('signed up as', email);

// Create project
await page.click('text=New project');
await page.waitForTimeout(300);
await page.click('text=Create project');
await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 30000 });
await page.waitForTimeout(6000);
await page.screenshot({ path: `${OUT}/03-editor.png` });

// Check the engine booted
const boot = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return e ? {
    backend: e.bootInfo?.backend,
    gpu: e.bootInfo?.capabilities?.gpu?.renderer,
    meshes: e.scene?.meshes?.length,
    camAlpha: e.camera?.alpha,
    entityHandles: e.sync?.allMeshes?.().length,
  } : null;
});
log('engine:', JSON.stringify(boot));

// Select an object from the hierarchy
const treeItems = await page.$$eval('#nexo-hierarchy [role=treeitem]', (els) => els.map((e) => e.getAttribute('data-entity-name')));
log('hierarchy:', treeItems.join(' | '));
await page.click('#nexo-hierarchy [data-entity-name="Chrome Block"]');
await page.waitForTimeout(800);
await page.screenshot({ path: `${OUT}/04-selected.png` });

// Modify transform via inspector
const posInput = await page.$('#nexo-inspector input[data-prop="position.y"]');
if (posInput) {
  await posInput.click({ clickCount: 3 });
  await posInput.type('2.4');
  await posInput.press('Enter');
}
await page.waitForTimeout(1200);
const pos = await page.evaluate(() => {
  const s = window.__nexoEditorState?.() ?? null;
  return s;
});
log('state hook:', JSON.stringify(pos));
await page.screenshot({ path: `${OUT}/05-transform.png` });

// Change environment: time of day
await page.click('role=tab[name="World"]').catch(() => {});
await page.click('button[role=tab]:has-text("World")').catch(() => {});
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/06-world.png` });

// Perf sample
const perf = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return e?.perf?.getHistory?.().slice(-3) ?? null;
});
log('perf:', JSON.stringify(perf));

log('console errors:', errors.length ? errors.slice(0, 12) : 'none');
fs.writeFileSync(`${OUT}/errors.json`, JSON.stringify(errors, null, 2));
await browser.close();
