/**
 * Suite K — the user's two live failures, verified on the real GPU path.
 *
 * K1  A real request ("add a tree") through the real AI pipeline must produce
 *     visible geometry in the world and a camera that looks at it.
 * K2  The mechanical verifier must refuse to certify an empty node as a tree.
 * K3  Render health: the render loop advances and never goes stale, even under
 *     AI-style document churn (the "black viewport" symptom).
 *
 * Runs on **WebGPU** with SwiftShader (the same backend the user's machine
 * picks); a WebGL2 run is not evidence for this bug class.
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const OUT = '/home/user/qa';
const BASE = process.env.NEXO_URL || 'http://127.0.0.1:5173/';
const results = [];
const ok = (name, pass, note = '') => {
  results.push({ name, pass, note });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${note ? ` — ${note}` : ''}`);
};

const args = [
  '--no-sandbox',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-angle=vulkan',
  '--use-vulkan=swiftshader',
  '--enable-unsafe-swiftshader',
  '--disable-vulkan-surface',
  // 2 GB sandbox: render to shm off, one GPU process, small sky not needed.
  '--disable-dev-shm-usage',
  '--js-flags=--max-old-space-size=768',
];
const browser = await chromium.launch({ args });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 780 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.split('\n')[0].slice(0, 240)));
let crashed = false;
page.on('crash', () => { crashed = true; console.log('PAGE CRASH'); });
const alive = () => page.evaluate(() => 1).then(() => true).catch(() => false);
page.on('console', (m) => {
  if (m.type() === 'error') errs.push('console ' + m.text().slice(0, 240));
});
const cdp = await ctx.newCDPSession(page);
const shot = async (name) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, 'base64'));
};
const clickText = (re, sel = 'button') =>
  page.evaluate(
    ({ re, sel }) => {
      const rx = new RegExp(re, 'i');
      const el = [...document.querySelectorAll(sel)].find((n) => rx.test(n.textContent || '') && n.offsetParent !== null);
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return true;
    },
    { re: re.source, sel },
  );

await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.auth-screen', { timeout: 60000 });
// Dev harness: mints an in-memory session (dev builds only, no network).
const signed = await page.evaluate(async () => {
  const dev = window.__nexoDevSignIn;
  if (!dev) return { ok: false, why: 'no dev hook' };
  return dev('qa@studio.local', 'QA Studio');
});
if (!signed?.ok) throw new Error('dev sign-in failed: ' + JSON.stringify(signed));
await page.waitForSelector('.hub', { timeout: 60000 });
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => /create the starter scene/i.test(b.textContent || ''));
  btn?.click();
});
await shot('k1-hub');
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => /create the starter scene/i.test(b.textContent || ''));
  btn?.click();
});
// Give the (software) GPU time to boot the engine, then open the AI panel so
// the orchestrator store and its runner context are mounted.
const booted = await page
  .waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 })
  .then(() => true)
  .catch(() => false);
const opened = await page.evaluate(() => {
  const btn = document.querySelector('[data-nexo-action="ai"]');
  if (btn) { btn.click(); return 'toolbar'; }
  return 'missing';
});
console.log('AI PANEL', opened);
await page.waitForTimeout(6000);
ok('K0a engine booted', booted);
const backend = await page.evaluate(() => window.__nexoEngine?.bootInfo?.backend ?? window.__nexoEngine?.getRenderHealth?.().backend ?? 'unknown');
ok('K0 running on WebGPU', backend === 'webgpu', `backend ${backend}`);

// --- K1: real AI request, real pipeline -----------------------------------
const aiProbe = await page.evaluate(async () => {
  const store = window.__nexoAI;
  if (!store) return { online: false, why: 'no __nexoAI' };
  await store.getState().refresh?.();
  const r = await fetch('/api/ai/providers').then((x) => x.json()).catch((e) => ({ error: String(e) }));
  return {
    online: !!store.getState().serverOnline,
    error: store.getState().serverError,
    raw: r.error ? r : `providers:${r.providers?.length}`,
    ctx: !!window.__nexoCtx,
  };
});
console.log('AI', JSON.stringify(aiProbe).slice(0, 400));
const hasAI = aiProbe.online;
ok('K1a AI server reachable from the editor', hasAI);
if (hasAI) {
  // Kick the pipeline off without awaiting it inside the page: a slow provider
  // chain can outlive a single evaluate and would hide a crash.
  await page.evaluate(() => {
    const store = window.__nexoAI;
    store.getState().setAutoVisualReview?.(false);
    window.__kDone = false;
    store
      .getState()
      .send('add a tree in the middle of the scene and frame it', window.__nexoCtx, { approve: true })
      .catch((e) => console.log('AI run failed', String(e)))
      .finally(() => {
        window.__kDone = true;
      });
  });
  const finished = await page
    .waitForFunction(() => window.__kDone === true, undefined, { timeout: 480000, polling: 2000 })
    .then(() => true)
    .catch(() => false);
  console.log('AI run finished:', finished, 'alive:', await alive());
  const res = await page.evaluate(() => {
    const s = window.__nexoAI.getState();
    return {
      ok: true,
      messages: s.messages.slice(-1).map((m) => ({ role: m.role, text: (m.text || '').slice(0, 400) })),
      verify: s.messages.filter((m) => m.verify).slice(-1).map((m) => m.verify),
      results: (s.lastRun?.results ?? []).map((r) => ({ tool: r.tool, ok: r.ok, error: r.error })),
      log: s.log.slice(0, 6).map((l) => l.text),
    };
  });
  const calls = res.results ?? [];
  ok('K1b tool calls executed', res.ok && calls.filter((c) => c.ok).length > 0, JSON.stringify(calls).slice(0, 300));
  await page.waitForTimeout(9000);
  await shot('k1-after-tree');

  const world = await page.evaluate(() => {
    const engine = window.__nexoEngine;
    const doc = window.__nexoStore.getState().doc;
    const treeish = doc.entities.filter((e) => /tree|trunk|canopy|leaf|foliage/i.test(e.name));
    const drawn = treeish.filter((e) => {
      const mesh = engine.sync.getMesh(e.id);
      return mesh && mesh.isVisible && mesh.visibility > 0 && engine.scene.isActiveMesh(mesh);
    });
    const cam = engine.camera;
    const dist = drawn.length
      ? Math.min(...drawn.map((e) => {
          const p = engine.sync.getMesh(e.id).getAbsolutePosition();
          return Math.hypot(cam.position.x - p.x, cam.position.y - p.y, cam.position.z - p.z);
        }))
      : null;
    return {
      entities: doc.entities.length,
      treeish: treeish.map((e) => `${e.name}:${e.mesh.primitive}:${e.mesh.enabled}`),
      drawn: drawn.map((e) => e.name),
      dist: dist === null ? null : Number(dist.toFixed(2)),
      radius: Number(cam.radius.toFixed(2)),
      health: engine.getRenderHealth(),
    };
  });
  ok('K1c a tree entity exists', world.treeish.length > 0, world.treeish.join(', ').slice(0, 240));
  ok('K1d the tree is actually drawn', world.drawn.length > 0, world.drawn.join(', ').slice(0, 200));
  ok('K1e camera is on the tree', world.dist !== null && world.dist < world.radius * 2, `dist ${world.dist} / radius ${world.radius}`);
  const verdict = res.verify?.[0];
  ok(
    'K1f verifier result is self-consistent',
    !verdict || verdict.satisfied === (world.drawn.length > 0),
    JSON.stringify(verdict).slice(0, 320),
  );
  if (verdict?.checks) ok('K1g mechanical checks reported', verdict.checks.length > 0, JSON.stringify(verdict.checks).slice(0, 320));
}

// --- K2: the verifier must reject an empty node posing as a tree ----------
const k2 = await page.evaluate(() => {
  if (!window.__nexoStore) return { why: 'no store bridge' };
  const store = window.__nexoStore;
  // Start from a document with no tree at all, otherwise the tree K1 built
  // legitimately satisfies the check and the guard is not exercised.
  const treeIds = store.getState().doc.entities.filter((e) => /tree|foliage|canopy|trunk/i.test(e.name)).map((e) => e.id);
  if (treeIds.length) store.getState().deleteEntities(treeIds);
  store.getState().select(null);
  const before = JSON.parse(JSON.stringify(store.getState().doc));
  const id = store.getState().addEntity('empty', null);
  store.getState().renameEntity?.(id, 'Tree 99');
  const doc = store.getState().doc;
  const mod = window.__nexoVerify;
  if (!mod) return { why: 'no verify bridge' };
  const checks = mod.mechanicalChecks('add a tree', doc, before);
  return { checks, treeNodes: doc.entities.filter((e) => /tree/i.test(e.name)).map((e) => `${e.name}:${e.mesh.primitive}`) };
});
ok(
  'K2 empty node is rejected as a tree',
  k2.checks?.find((c) => c.label === 'tree has visible geometry')?.ok === false,
  JSON.stringify(k2).slice(0, 300),
);

// --- K3: render loop stays alive under churn ------------------------------
const churn = await page.evaluate(async () => {
  const engine = window.__nexoEngine;
  const store = window.__nexoStore;
  const start = engine.getRenderHealth().frameId;
  for (let i = 0; i < 8; i++) {
    const id = store.getState().addEntity(['sphere', 'cylinder', 'cone', 'torus'][i % 4]);
    await new Promise((r) => setTimeout(r, 250));
    store.getState().selectEntity?.(id);
  }
  await new Promise((r) => setTimeout(r, 4000));
  const health = engine.getRenderHealth();
  return { start, health };
});
ok('K3a frames keep advancing', churn.health.frameId > churn.start, `${churn.start} → ${churn.health.frameId}`);
ok('K3b renderer not stalled', churn.health.lastFrameAgoMs < 5000, `${Math.round(churn.health.lastFrameAgoMs)} ms ago`);
ok('K3c no loop restarts', churn.health.loopRestarts === 0, `restarts ${churn.health.loopRestarts}, failures ${churn.health.failures}`);
await shot('k3-after-churn');

const fatal = errs.filter((e) => !/favicon|Download the React|WebGPU|GPUAdapter|deprecat/i.test(e));
ok('K4 no page errors', fatal.length === 0, fatal.slice(0, 3).join(' | '));

await browser.close();
const passed = results.filter((r) => r.pass).length;
console.log(`\nSUITE K ${passed}/${results.length}`);
fs.writeFileSync(`${OUT}/suiteK.json`, JSON.stringify(results, null, 2));
process.exit(passed === results.length ? 0 : 1);
