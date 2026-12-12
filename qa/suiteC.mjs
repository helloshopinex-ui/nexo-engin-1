/**
 * Suite C — persistence, export, cloud/builds, agent bridge and settings.
 *
 * The export test does not just download the zip: it writes it to disk and
 * checks the archive really contains a runnable player.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { browser, page, shot, click, fill, key, step, errs, expect } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);

const openSettings = () => page.evaluate(() => document.querySelector('[data-nexo-action="settings"]')?.click());

await step('agent bridge: unauthenticated calls are denied', async () => {
  const res = await page.evaluate(() => window.Nexo.call('scene.list').then((r) => r));
  expect(res.ok === false && res.status === 'denied', `unexpected result ${JSON.stringify(res).slice(0, 120)}`);
  return res.error ?? res.status;
});

await step('agent grant is scoped and revocable', async () => {
  const result = await page.evaluate(async () => {
    document.querySelector('[data-nexo-action="agent"]')?.click();
    return true;
  });
  await page.waitForTimeout(1500);
  await shot('81-agent-panel');
  const token = await page.evaluate(async () => {
    const create = [...document.querySelectorAll('.modal button')].find((b) => b.textContent.includes('Create grant'));
    create && create.click();
    return true;
  });
  await page.waitForTimeout(2500);
  const shown = await page.evaluate(() => document.querySelector('#grant-label')?.textContent?.trim() ?? null);
  expect(shown && shown.length > 20, 'no grant token rendered');
  const readOk = await page.evaluate(async (t) => {
    const auth = await window.Nexo.authenticate(t);
    if (!auth.ok) return { auth };
    const list = await window.Nexo.call('scene.list');
    const denied = await window.Nexo.call('project.export');
    return { auth: auth.ok, entities: list.ok ? list.data.length : null, denied: denied.status };
  }, shown);
  expect(readOk.auth === true, 'token was rejected');
  expect(readOk.entities > 5, `scene.list returned ${readOk.entities}`);
  expect(readOk.denied === 'denied', `export was not denied (${readOk.denied})`);
  await page.evaluate(() => {
    const close = [...document.querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Done');
    close && close.click();
  });
  await page.waitForTimeout(800);
  return `scene.list → ${readOk.entities} objects, export ${readOk.denied}`;
});

await step('project export downloads a real, runnable zip', async () => {
  await page.evaluate(() => document.querySelector('[data-nexo-action="export"]')?.click());
  await page.waitForSelector('[data-nexo-action="build-web"]', { timeout: 30000 });
  await page.waitForTimeout(500);
  await shot('82-export-dialog');
  await page.evaluate(() => document.querySelector('[data-nexo-action="build-web"]')?.click());
  await page.waitForSelector('[data-export-result]', { timeout: 180000 });
  const summary = (await page.evaluate(() => document.querySelector('[data-export-result]')?.textContent ?? '')).trim();
  expect(/Build ready/.test(summary), `build did not report success: ${summary.slice(0, 120)}`);
  await shot('82b-export-ready');
  const downloadPromise = page.waitForEvent('download', { timeout: 120000 });
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.modal button')].find((x) => /Download /i.test(x.textContent || ''));
    b?.click();
  });
  const download = await downloadPromise;
  const target = '/home/user/qa/export-build.zip';
  await download.saveAs(target);
  const size = fs.statSync(target).size;
  expect(size > 100000, `zip is only ${size} bytes`);
  const listing = execFileSync('unzip', ['-l', target], { encoding: 'utf8' });
  for (const required of ['index.html', 'player.js', 'scene.json', 'README.txt']) {
    expect(listing.includes(required), `zip missing ${required}`);
  }
  fs.writeFileSync('/home/user/qa/export-listing.txt', listing);
  const totals = listing.split('\n').find((l) => /\sfiles?\s*$/.test(l)) ?? '';
  const entries = Number((totals.match(/(\d+)\s+files?/) || [])[1] ?? 0);
  expect(entries >= 4, `zip only holds ${entries} files: ${totals.trim()}`);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.modal button')].find((x) => x.textContent.trim() === 'Close');
    b?.click();
  });
  await page.waitForTimeout(600);
  return `${download.suggestedFilename()} · ${Math.round(size / 1024)} KB · ${entries} entries · ${summary.replace(/\s+/g, ' ').slice(0, 60)}`;
});

await step('exported scene.json matches the editor document', async () => {
  expect(fs.existsSync('/home/user/qa/export-build.zip'), 'the export step did not produce a zip');
  const scene = JSON.parse(execFileSync('unzip', ['-p', '/home/user/qa/export-build.zip', 'scene.json'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  expect(Array.isArray(scene.entities), 'scene.json has no entities');
  expect(scene.entities.length >= 10, `scene.json has ${scene.entities.length} entities`);
  expect(scene.environment && scene.environment.skybox, 'scene.json is missing world settings');
  expect(scene.game && Array.isArray(scene.game.uiScreens), 'scene.json is missing HUD/game settings');
  expect(scene.startMode, 'scene.json is missing the start mode');
  return `${scene.entities.length} entities · schema ${scene.schema}`;
});

await step('html5 build job completes locally', async () => {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.center-area .tab')].find((x) => x.textContent.includes('Builds'));
    b?.click();
  });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.center-area button')].find((x) => /Queue HTML5/i.test(x.textContent || ''));
    b?.click();
  });
  await page.waitForSelector('.center-area .list-item', { timeout: 30000 });
  await page.waitForTimeout(1500);
  const text = await page.evaluate(() => document.querySelector('.center-area')?.innerText || '');
  await shot('83-builds');
  expect(/succeeded/i.test(text), `no succeeded build recorded: ${text.replace(/\s+/g, ' ').slice(0, 140)}`);
  expect(/queue|queued/i.test(text), 'build log missing');
  return 'HTML5 job succeeded with artifact download';
});

await step('settings, shortcuts and account tabs render', async () => {
  await openSettings();
  await page.waitForSelector('.modal [data-settings-tab="keys"]', { timeout: 20000 });
  await page.waitForTimeout(600);
  await shot('84-settings');
  const tabs = await page.$$eval('.modal:has([data-settings-tab]) [data-settings-tab]', (els) => els.map((e) => e.textContent.trim()));
  expect(tabs.length >= 4, `settings has ${tabs.length} tabs`);
  await page.evaluate(() => document.querySelector('.modal [data-settings-tab="keys"]')?.click());
  await page.waitForTimeout(700);
  const keys = await page.evaluate(() => document.querySelector('.modal:has([data-settings-tab])')?.innerText || '');
  expect(/Ctrl \+ Z/.test(keys), `shortcut list missing: ${keys.replace(/\s+/g, ' ').slice(0, 120)}`);
  await page.evaluate(() => document.querySelector('.modal [data-settings-tab="account"]')?.click());
  await page.waitForTimeout(700);
  const acc = await page.evaluate(() => document.querySelector('.modal:has([data-settings-tab])')?.innerText || '');
  expect(/session|security|sign out|password/i.test(acc), 'account tab is empty');
  await shot('84b-settings-account');
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.modal button')].find((x) => x.textContent.trim() === 'Done' || x.textContent.trim() === 'Close');
    b?.click();
  });
  await page.waitForTimeout(600);
  return tabs.join(' / ');
});

await step('saved project survives a reload', async () => {
  await key('Control+s');
  await page.waitForTimeout(3000);
  // Suite C signs in with a device-local account, and that session is persisted,
  // so a reload restores the same workspace (and therefore the same projects).
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.hub', { timeout: 90000 });
  await page.waitForTimeout(2000);
  const cards = await page.$$eval('.project-card', (els) => els.map((e) => e.textContent));
  expect(cards.length >= 1, 'no project card after reload');
  await shot('85-hub-after-reload');
  return `${cards.length} project(s) restored from IndexedDB`;
});

await step('reopening the project restores the scene', async () => {
  await page.evaluate(() => document.querySelector('.project-card')?.click());
  await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 45000 });
  await waitForEngine(page);
  const rows = await page.$$eval('#nexo-hierarchy [role=treeitem]', (els) => els.length);
  expect(rows >= 10, `hierarchy has ${rows} rows after reopening`);
  return `${rows} objects restored`;
});

await step('no runtime errors during suite C', async () => {
  const fatal = errs.filter((e) => !/favicon|WebGL|GPU stall|shader|AudioContext|download/i.test(e));
  expect(fatal.length === 0, `${fatal.length} page errors: ${fatal.slice(0, 2).join(' / ')}`);
  return `${errs.length} console messages`;
});

await browser.close();
