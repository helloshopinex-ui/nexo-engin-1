import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const out = (m) => fs.appendFileSync('/home/user/qa/diagP.log', m + '\n');
const { browser, page, click, errs } = await setup();
page.on('pageerror', (e) => out('pageerror: ' + e.message.slice(0, 300)));
await signInAndCreateProject(page, click);
await waitForEngine(page);
out('engine ready');
const fetchMs = await page.evaluate(async () => {
  const t = performance.now();
  const r = await fetch('/player-dist/player.js');
  const b = await r.arrayBuffer();
  return { status: r.status, bytes: b.byteLength, ms: Math.round(performance.now() - t) };
});
out('fetch ' + JSON.stringify(fetchMs));
const res = await page.evaluate(async () => {
  const { exportWebBuild } = await import('/src/export/webExporter.ts');
  const store = (await import('/src/state/editorStore.ts')).useEditor;
  const doc = store.getState().doc;
  const marks = [];
  let t = performance.now();
  try {
    const r = await exportWebBuild({
      project: doc,
      onProgress: (p, m) => { const n = performance.now(); marks.push(`${p}% ${m} +${Math.round(n - t)}ms`); t = n; },
    });
    return { ok: true, size: r.size, files: r.fileCount, warnings: r.warnings, marks };
  } catch (e) {
    return { ok: false, err: String(e).slice(0, 300), marks };
  }
});
out('export ' + JSON.stringify(res).slice(0, 1200));
out('errs ' + JSON.stringify(errs.slice(0, 5)).slice(0, 400));
await browser.close();
