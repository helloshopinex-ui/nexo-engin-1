/**
 * Suite X (harness) — an uploaded HTML game opens, runs, and can be edited.
 *
 * Uses the real `HtmlGamePanel`, real stores and the real console bridge, mounted
 * by `qa/harness/htmlPanel.tsx` on its own Vite server (port 5174) with no 3D
 * engine — on this 2 GB box the Babylon viewport cannot be booted reliably, and
 * the HTML surface does not need it.
 *
 *   1. dropping an HTML file opens it and runs the game
 *   2. the game really runs — its own frame counter advances
 *   3. its console output reaches the editor console
 *   4. the source can be edited and saved into the project document
 *   5. "Apply & run" restarts the game with the edited source
 *   6. the exported build ships the game as index.html, not the player shell
 */
import fs from 'node:fs';
import path from 'node:path';
// Playwright is not inside the workspace (node_modules is not snapshotted), so
// resolve it locally first and fall back to the image's copy.
const { chromium } = await import('playwright').catch(() => import('/opt/playwright/node_modules/playwright/index.js'));

const HARNESS = 'http://127.0.0.1:5174/qa/harness/';
const FIXTURE_URL = `http://127.0.0.1:5174/qa/fixtures/somudrer-par-ban-realistic-v7.html`;
const OUT = '/home/user/engine-app/qa/out';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
page.on('pageerror', (e) => errs.push(String(e)));

const check = async (name, fn) => {
  const at = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail, ms: Date.now() - at });
    console.log(`PASS  ${name} → ${detail}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message, ms: Date.now() - at });
    console.log(`FAIL  ${name} :: ${err.message}`);
  }
};
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
// CDP screenshots work where `page.screenshot` stalls (it waits for fonts and for
// a rAF tick, and this harness' own rAF loop can be starved on a 2 GB box).
const cdp = await page.context().newCDPSession(page);
const shot = async (file) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, file), Buffer.from(data, 'base64'));
};

await page.goto(HARNESS, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__harnessReady === true && !!document.querySelector('[data-testid="html-panel"]'), undefined, { timeout: 120000, polling: 200 });
await shot('x0-empty.png');

// The harness mounts only the panel, so the session has to be established the
// way the app establishes it — the local (offline) account and its workspace.
const signedIn = await page.evaluate(async () => {
  const { useSession } = await import('/src/state/session.ts');
  const ok = await useSession.getState().registerLocal('qa@nexo.local', 'qa-password-1', 'QA Bot', 'QA Workspace');
  if (!ok) return { ok: false, reason: 'registerLocal failed' };
  const { user, workspace } = useSession.getState();
  return { ok: !!user && !!workspace, user: user?.id ?? null, workspace: workspace?.id ?? null };
});
if (!signedIn.ok) {
  // A second run on the same profile already has the account: sign in instead.
  const again = await page.evaluate(async () => {
    const { useSession } = await import('/src/state/session.ts');
    const ok = await useSession.getState().loginLocal('qa@nexo.local', 'qa-password-1');
    const { user, workspace } = useSession.getState();
    return { ok, user: user?.id ?? null, workspace: workspace?.id ?? null };
  });
  if (!again.ok) throw new Error(`could not establish a session: ${JSON.stringify(again)}`);
  console.log(`session: signed in (existing account) · workspace ${again.workspace}`);
} else {
  console.log(`session: registered · workspace ${signedIn.workspace}`);
}

await check('dropping an HTML file opens it and runs the game', async () => {
  // A real drop carrying a real File, built from the fixture's own bytes.
  const dropped = await page.evaluate(async (url) => {
    const text = await (await fetch(url)).text();
    const file = new File([text], 'somudrer-par-ban-realistic-v7.html', { type: 'text/html' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const target = document.querySelector('[data-testid="html-panel"]');
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return file.size;
  }, FIXTURE_URL);

  await page.waitForFunction(() => !!document.querySelector('[data-testid="html-frame"]'), undefined, { timeout: 60000, polling: 200 });
  const handle = await page.$('[data-testid="html-frame"]');
  const frame = await handle.contentFrame();
  await frame.waitForFunction(() => !!document.querySelector('#sea'), undefined, { timeout: 60000 });
  const info = await frame.evaluate(() => ({
    title: document.title,
    banner: document.querySelector('[data-testid="game-banner"]')?.textContent ?? null,
    canvasPainted: (() => {
      const c = document.querySelector('canvas');
      if (!c) return 0;
      const probe = document.createElement('canvas');
      probe.width = c.width;
      probe.height = c.height;
      probe.getContext('2d').drawImage(c, 0, 0);
      const px = probe.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let nonEmpty = 0;
      for (let i = 3; i < px.length; i += 4 * 997) if (px[i] > 0) nonEmpty++;
      return nonEmpty;
    })(),
  }));
  const stored = await page.evaluate(() => {
    const game = window.__nexoStore.getState().doc.game.htmlGame;
    return { name: game?.name ?? null, bytes: game?.source?.length ?? 0, runs: game?.runs ?? 0 };
  });
  await shot('x1-opened.png');
  expect(info.canvasPainted > 0, 'the game canvas is blank');
  expect(/সমুদ্রের পার/.test(info.banner ?? ''), `banner reads "${info.banner}"`);
  expect(stored.bytes > 2000, `only ${stored.bytes} bytes stored`);
  return `${dropped} B dropped · ${info.title} · ${stored.bytes} B in the project · runs ${stored.runs}`;
});

await check('the game runs — its own frame counter advances', async () => {
  const frame = await (await page.$('[data-testid="html-frame"]')).contentFrame();
  const frames = await frame.evaluate(async () => {
    const read = () => Number(document.getElementById('frames')?.textContent ?? '0');
    const before = read();
    await new Promise((r) => setTimeout(r, 2000));
    return { before, after: read() };
  });
  expect(frames.after > frames.before, `frame counter did not advance ${JSON.stringify(frames)}`);
  return `animation frames ${frames.before} → ${frames.after}`;
});

await check('the game’s console output reaches the editor', async () => {
  const line = await page.evaluate(() => document.querySelector('[data-testid="html-console"]')?.textContent ?? '');
  expect(/somudrer-par-ban-realistic-v7 ready/.test(line), `console shows "${line.slice(0, 140)}"`);
  return `console panel shows “somudrer-par-ban-realistic-v7 ready”`;
});

await check('the source is editable and the edit is saved into the project', async () => {
  const edited = await page.evaluate(() => {
    const area = document.querySelector('[data-testid="html-source"] textarea');
    const before = area.value;
    const next = before.replace('সমুদ্রের পার · Realistic v7', 'সমুদ্রের পার · EDITED v8');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, next);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return { changed: next !== before, chars: next.length };
  });
  expect(edited.changed, 'the editor text was not replaced');
  await page.waitForFunction(() => !document.querySelector('[data-testid="html-save"]')?.disabled, undefined, { timeout: 20000, polling: 200 });
  await page.evaluate(() => document.querySelector('[data-testid="html-save"]').click());
  await page.waitForFunction(
    () => (window.__nexoStore.getState().doc.game.htmlGame?.source ?? '').includes('EDITED v8'),
    undefined,
    { timeout: 20000, polling: 200 },
  );
  const bytes = await page.evaluate(() => window.__nexoStore.getState().doc.game.htmlGame.source.length);
  return `${edited.chars} chars edited · ${bytes} B saved into doc.game.htmlGame`;
});

await check('Apply & run restarts the game with an *unsaved* edit', async () => {
  // Apply & run is deliberately disabled once the edit is saved — it applies
  // unsaved source. So make a second, unsaved edit and apply that.
  await page.evaluate(() => {
    const area = document.querySelector('[data-testid="html-source"] textarea');
    const next = area.value.replace('সমুদ্রের পার · EDITED v8', 'সমুদ্রের পার · APPLIED v9');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, next);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const enabled = await page
    .waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="html-apply"]');
        return !!btn && !btn.disabled;
      },
      undefined,
      { timeout: 20000, polling: 200 },
    )
    .then(() => true)
    .catch(() => false);
  expect(enabled, 'Apply & run never enabled for an unsaved edit');
  await page.evaluate(() => document.querySelector('[data-testid="html-apply"]').click());
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="html-frame"]')?.getAttribute('srcdoc') ?? '').includes('APPLIED v9'),
    undefined,
    { timeout: 30000, polling: 200 },
  );
  const frame = await (await page.$('[data-testid="html-frame"]')).contentFrame();
  await frame.waitForFunction(() => !!document.querySelector('[data-testid="game-banner"]'), undefined, { timeout: 30000 });
  const info = await frame.evaluate(() => ({
    banner: document.querySelector('[data-testid="game-banner"]').textContent,
    sea: !!document.querySelector('#sea'),
  }));
  const persisted = await page.evaluate(() => window.__nexoStore.getState().doc.game.htmlGame.source.includes('APPLIED v9'));
  expect(/APPLIED v9/.test(info.banner), `the running game still shows "${info.banner}"`);
  expect(persisted, 'Apply & run did not persist the source');
  await shot('x2-edited.png');
  return `the running game now shows “${info.banner}” · canvas ${info.sea ? 'live' : 'missing'} · persisted`;
});

await check('after Apply & run the game actually paints again (not just parses)', async () => {
  // A remount that loads the document but never paints would look "running" in
  // the toolbar while showing a blank frame — exactly the failure a user would
  // report. Poll the frame itself: a painted canvas, advancing frames, and a
  // fresh `ready` line in the console.
  const frame = await (await page.$('[data-testid="html-frame"]')).contentFrame();
  const painted = await frame
    .waitForFunction(
      () => {
        const c = document.querySelector('#sea');
        if (!c || !c.width) return false;
        const probe = document.createElement('canvas');
        probe.width = 40;
        probe.height = 24;
        const ctx = probe.getContext('2d');
        ctx.drawImage(c, 0, 0, 40, 24);
        const px = ctx.getImageData(0, 0, 40, 24).data;
        let lit = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 40) lit++;
        return lit > 200; // most of the probe is sky/sea, not black
      },
      undefined,
      { timeout: 60000, polling: 300 },
    )
    .then(() => true)
    .catch(() => false);
  const frames = await frame.evaluate(async () => {
    const read = () => Number(document.getElementById('frames')?.textContent ?? '0');
    const before = read();
    await new Promise((r) => setTimeout(r, 1500));
    return { before, after: read() };
  });
  const consoleText = await page.evaluate(() => document.querySelector('[data-testid="html-console"]')?.textContent ?? '');
  expect(painted, 'the frame stayed blank after Apply & run');
  expect(frames.after > frames.before, `frames did not advance after Apply ${JSON.stringify(frames)}`);
  expect(/ready/i.test(consoleText), `no ready line after Apply: "${consoleText.slice(0, 120)}"`);
  await shot('x2b-applied.png');
  return `painted · frames ${frames.before} → ${frames.after} · console shows a fresh ready line`;
});

await check('the run document carries the console bridge into <head>', async () => {
  const info = await page.evaluate(() => {
    const srcdoc = document.querySelector('[data-testid="html-frame"]').getAttribute('srcdoc');
    return {
      bridge: srcdoc.includes('__nexo') && srcdoc.includes('NexoHost'),
      insideHead: srcdoc.indexOf('__nexo') > 0 && srcdoc.indexOf('__nexo') < srcdoc.indexOf('</head>'),
      beforeGame: srcdoc.indexOf('__nexo') < srcdoc.indexOf('<canvas'),
      chars: srcdoc.length,
    };
  });
  expect(info.bridge, 'the bridge script is missing from the run document');
  expect(info.insideHead, 'the bridge was not injected inside <head>');
  expect(info.beforeGame, 'the bridge was injected after the game markup');
  return `bridge inside <head>, ahead of the game · ${info.chars} chars`;
});

await check('the edit survives a reload of the page (saved, not just in memory)', async () => {
  // Persist exactly as the editor does: saveCurrentProject → LocalProjectStore → IndexedDB.
  const saved = await page.evaluate(async () => {
    const { saveCurrentProject } = await import('/src/state/save.ts');
    return saveCurrentProject({ forceVersion: false, reason: 'qa' });
  });
  expect(saved, 'saveCurrentProject returned false');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__harnessReady === true, undefined, { timeout: 90000, polling: 200 });
  // The harness does not boot the session store, so restore it here: a device
  // session is in localStorage and `restore()` rehydrates user + workspace.
  const restored = await page.evaluate(async () => {
    const { useSession } = await import('/src/state/session.ts');
    await useSession.getState().restore();
    const { user, workspace } = useSession.getState();
    return { user: user?.id ?? null, workspace: workspace?.id ?? null, status: useSession.getState().status };
  });
  expect(!!restored.user, `the device session did not restore: ${JSON.stringify(restored)}`);

  const info = await page.evaluate(async () => {
    const { LocalProjectStore } = await import('/src/storage/projectStore.ts');
    const { useSession } = await import('/src/state/session.ts');
    const { workspace, user } = useSession.getState();
    if (!workspace || !user) return { error: 'no session persisted' };
    const store = new LocalProjectStore(workspace.id, user.id);
    const list = await store.list();
    const doc = await store.get(list[0].id);
    const game = doc?.game?.htmlGame;
    // Re-open it in the fresh page, the way a user reopens the project.
    if (doc) window.__nexoStore.getState().resetDocument(doc);
    return {
      projects: list.length,
      name: game?.name ?? null,
      bytes: game?.source?.length ?? 0,
      edited: (game?.source ?? '').includes('APPLIED v9'),
    };
  });
  expect(!info.error, info.error ?? '');
  expect(!!info.name, 'the HTML game is gone from the saved project');
  expect(info.edited, 'the edit was lost from the saved project');
  return `${info.name} · ${info.bytes} B read back from IndexedDB after a reload`;
});

await check('the exported build ships the game as index.html', async () => {
  await page.waitForFunction(() => window.__harnessReady === true, undefined, { timeout: 60000, polling: 200 });
  const reopened = await page.evaluate(async () => {
    const { LocalProjectStore } = await import('/src/storage/projectStore.ts');
    const { useSession } = await import('/src/state/session.ts');
    if (!useSession.getState().user) await useSession.getState().restore();
    const { workspace, user } = useSession.getState();
    if (!workspace || !user) return false;
    const store = new LocalProjectStore(workspace.id, user.id);
    const list = await store.list();
    const doc = await store.get(list[0].id);
    if (doc) window.__nexoStore.getState().resetDocument(doc);
    return !!doc?.game?.htmlGame;
  });
  expect(reopened, 'could not reopen the saved project for the export check');
  const run = async () => page.evaluate(async () => {
    const { exportWebBuild, unzipSync } = window.__nexoExport;
    const result = await exportWebBuild({ project: window.__nexoStore.getState().doc });
    const files = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    const decoder = new TextDecoder();
    const index = files['index.html'] ? decoder.decode(files['index.html']) : '';
    return {
      fileName: result.fileName,
      fileCount: result.fileCount,
      names: Object.keys(files),
      isGame: index.includes('সমুদ্রের পার') && index.includes('APPLIED v9'),
      isShell: index.includes('renderCanvas') && index.includes('player.js'),
      htmlCopies: Object.keys(files).filter((n) => n.endsWith('.html')),
    };
  });
  let info = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      info = await run();
      break;
    } catch (err) {
      if (attempt === 3) throw new Error(`export evaluate kept failing: ${err.message.split('\n')[0]}`);
      await page.waitForTimeout(3000);
      await page.waitForFunction(() => window.__harnessReady === true, undefined, { timeout: 60000, polling: 300 }).catch(() => {});
    }
  }
  expect(info.isGame, `index.html is not the uploaded game (files: ${info.names.join(', ')})`);
  expect(!info.isShell, 'index.html is still the Nexo player shell');
  return `${info.fileName} · ${info.fileCount} files · ${info.htmlCopies.join(' + ')}`;
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSUITE X ${results.length - failed.length}/${results.length}`);
const noise = errs.filter((e) => !/favicon|Download the React/i.test(e));
if (noise.length) console.log('console errors:', JSON.stringify(noise.slice(0, 5), null, 1));
fs.writeFileSync('/home/user/engine-app/qa/out/suiteX-results.json', JSON.stringify(results, null, 2));
await browser.close();
process.exit(failed.length ? 1 : 0);
