/**
 * Physics Lab smoke: opens the studio, runs the validation suite in-browser, builds
 * the live sandbox and confirms bodies actually move under the solver.
 *
 * Checks the *rendered DOM* for the pass count (so a React wiring bug fails, not just
 * the pure module) and the *scene graph* for motion (so a mesh-sync bug fails too).
 */
const { chromium } = await import('/home/user/qa/node_modules/playwright/index.mjs');
const fs = await import('node:fs');

const URL = process.env.STUDIO_URL || 'http://127.0.0.1:5173/';
const OUT = '/home/user/qa/out';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const report = {};
try {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => !!document.querySelector('.hub'), undefined, { timeout: 180000, polling: 400 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /starter scene|new scene|create/i.test(b.textContent || ''));
    btn?.click();
  });
  await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 180000 });
  await page.waitForFunction(() => !!window.__nexoEngine, null, { timeout: 180000 });
  await page.waitForTimeout(2000);

  // Open the Lab tab in the right dock.
  const tab = await page.$('button[title*="Physics Lab"]');
  report.tabFound = !!tab;
  if (tab) await tab.click();
  await page.waitForSelector('[data-testid="physics-lab"]', { timeout: 60000 });

  // Run the validation suite through the real UI button.
  await page.click('[data-testid="lab-run"]');
  await page.waitForSelector('[data-testid="lab-summary"]', { timeout: 120000 });
  report.summary = await page.textContent('[data-testid="lab-summary"]');
  report.cases = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="lab-case-"]')].map((el) => el.getAttribute('data-testid')));
  report.failedCases = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="lab-case-"]')]
      .filter((el) => el.textContent?.includes('✕'))
      .map((el) => el.getAttribute('data-testid')));

  // Build the live sandbox and watch bodies fall.
  await page.click('[data-testid="sandbox-start"]');
  await page.waitForTimeout(600);
  const before = await page.evaluate(() => {
    const scene = window.__nexoEngine.scene;
    return scene.meshes.filter((m) => m.name.startsWith('sandbox_')).map((m) => [m.name, +m.position.y.toFixed(3)]);
  });
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => {
    const scene = window.__nexoEngine.scene;
    return scene.meshes.filter((m) => m.name.startsWith('sandbox_')).map((m) => [m.name, +m.position.y.toFixed(3)]);
  });
  report.movedCount = before.filter(([name, y], i) => after[i] && Math.abs(after[i][1] - y) > 0.05 && name !== 'sandbox_floor' && name !== 'sandbox_water').length;
  report.telemetry = await page.textContent('[data-testid="sandbox-telemetry"]').catch(() => null);
  report.bodyRows = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="sandbox-bodies"] > div')].length);

  // Pause must actually freeze the simulation.
  await page.click('[data-testid="sandbox-pause"]');
  const pausedY = await page.evaluate(() => window.__nexoEngine.scene.getMeshByName('sandbox_steel')?.position.y ?? null);
  await page.waitForTimeout(700);
  const pausedY2 = await page.evaluate(() => window.__nexoEngine.scene.getMeshByName('sandbox_steel')?.position.y ?? null);
  report.pauseFroze = pausedY !== null && pausedY2 !== null && Math.abs(pausedY - pausedY2) < 1e-6;
  await page.click('[data-testid="sandbox-pause"]');

  // Gravity preset must change the world's acceleration vector.
  await page.click('[data-testid="gravity-moon"]');
  await page.waitForTimeout(200);
  report.moonGravity = await page.evaluate(() => {
    const sb = window.__nexoEngine.getSandbox();
    return sb?.getWorld().getSettings().gravity.acceleration ?? null;
  });

  // Stepping while paused must advance exactly one fixed step of simulated time.
  await page.click('[data-testid="sandbox-pause"]');
  const t1 = await page.evaluate(() => window.__nexoEngine.getSandbox().getWorld().getTime());
  await page.click('[data-testid="sandbox-step"]');
  await page.click('[data-testid="sandbox-step"]');
  const t2 = await page.evaluate(() => window.__nexoEngine.getSandbox().getWorld().getTime());
  report.stepAdvance = +(t2 - t1).toFixed(6);
  await page.click('[data-testid="sandbox-pause"]');

  await page.screenshot({ path: `${OUT}/physics-lab.png` });
  report.errors = errors.slice(0, 5);
} catch (err) {
  report.failure = String(err).split('\n')[0];
  report.errors = errors.slice(0, 5);
  try { await page.screenshot({ path: `${OUT}/physics-lab-fail.png` }); } catch { /* ignore */ }
} finally {
  await browser.close();
}

fs.writeFileSync(`${OUT}/physics-lab.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
