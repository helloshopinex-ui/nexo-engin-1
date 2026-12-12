import fs from 'node:fs';
const log = (...a) => { const line = a.join(' '); fs.appendFileSync('/home/user/qa/diagM.log', line + '\n'); };
try {
  const { setup, signInAndCreateProject, waitForEngine } = await import('./lib.mjs');
  const { browser, page, click, errs } = await setup();
  log('setup ok');
  await signInAndCreateProject(page, click);
  log('project created');
  await waitForEngine(page);
  log('engine ready');
  const res = await page.evaluate(() => window.Kosmos.call('scene.list'));
  log('unauth', JSON.stringify(res).slice(0, 80));
  await browser.close();
  log('done');
} catch (e) {
  log('ERROR', e.message);
}
