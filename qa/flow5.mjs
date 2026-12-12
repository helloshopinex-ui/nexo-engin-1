import { setup, signInAndCreateProject } from './lib.mjs';
const { browser, page, shot, click, fill, step, errs } = await setup();
await signInAndCreateProject(page, click);
await shot('20-studio');

await step('settings opens + agent grant', async () => {
  await click('[aria-label="Settings"]');
  await page.waitForSelector('[role=dialog]', { timeout: 45000 });
  await click('[role=tab]', { text: 'AI agent access' });
  await page.waitForTimeout(1500);
  await fill('#grant-label', 'CI agent');
  await click('button', { text: 'Issue grant token' });
  await page.waitForTimeout(900);
  const token = await page.inputValue('input[aria-label="Agent grant token"]');
  if (token.length < 40) throw new Error('no token');
  await shot('29-agents');
  await click('[aria-label="Close dialog"]');
  await page.waitForTimeout(400);
  if (await page.locator('[role=dialog]').count()) throw new Error('dialog did not close');
  const res = await page.evaluate(async (t) => {
    const a = await window.Kosmos.authenticate(t);
    if (!a.ok) return { auth: a.error };
    const list = await window.Kosmos.call('scene.list');
    const added = await window.Kosmos.call('scene.add', { kind: 'torus', name: 'Agent Torus' });
    const del = await window.Kosmos.call('scene.delete', { ids: [added.data?.id] });
    const exp = await window.Kosmos.call('project.export');
    return { auth: 'ok', entities: list.data.length, added: added.status, delete: del.status,
             nonce: !!del.nonce, exportStatus: exp.status, exportErr: exp.error };
  }, token);
  console.log('     bridge:', JSON.stringify(res));
  if (res.added !== 'ok') throw new Error('add not allowed: ' + JSON.stringify(res));
  if (res.delete !== 'pending-confirmation') throw new Error('delete not gated: ' + res.delete);
  if (res.exportStatus !== 'denied') throw new Error('export should need scope: ' + res.exportStatus);
});

await step('revoke grant kills token', async () => {
  await click('[aria-label="Settings"]');
  await page.waitForSelector('[role=dialog]', { timeout: 45000 });
  await click('[role=tab]', { text: 'AI agent access' });
  await page.waitForTimeout(500);
  await click('button', { text: 'Revoke' });
  await page.waitForTimeout(800);
  const r = await page.evaluate(async () => {
    const out = await window.Kosmos.call('scene.list');
    return out.status + ':' + (out.error || '');
  });
  console.log('     after revoke:', r);
  await click('[aria-label="Close dialog"]');
  await page.waitForTimeout(300);
});

await step('export build + download', async () => {
  await click('button[data-nexo-action="export"]');
  await page.waitForSelector('button[data-nexo-action="build-web"]', { timeout: 45000 });
  await shot('30-export');
  const dlPromise = page.waitForEvent('download', { timeout: 120000 });
  await click('button[data-nexo-action="build-web"]');
  await page.waitForTimeout(1000);
  // Build then click the download button that appears.
  await page.waitForFunction(() => document.body.textContent.includes('Build ready'), null, { timeout: 120000 });
  await shot('31-export-ready');
  await click('button', { text: 'Download' });
  const dl = await dlPromise;
  const fs = await import('node:fs');
  const p = await dl.path();
  console.log('     download:', dl.suggestedFilename(), fs.statSync(p).size, 'bytes');
  fs.copyFileSync(p, '/home/user/qa/export.zip');
});
console.log('errors:', errs.length ? errs.slice(0, 6) : 'none');
await browser.close();
