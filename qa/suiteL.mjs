/**
 * Suite L — node library + quick-add palette.
 *
 * L1  every new node kind builds real geometry (no silent no-op kinds),
 * L2  compound props are single entities whose parts are parented and shaded,
 * L3  the quick-add palette adds through the same store path and frames the node,
 * L4  a mix of props renders without console errors.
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

const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.split('\n')[0].slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
const cdp = await ctx.newCDPSession(page);
const shot = async (name) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, 'base64'));
};

await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.auth-screen', { timeout: 60000 });
await page.evaluate(() => window.__nexoDevSignIn());
await page.waitForSelector('.hub', { timeout: 60000 });
await page.evaluate(() => [...document.querySelectorAll('button')].find(b => /create the starter scene/i.test(b.textContent || ''))?.click());
await page.waitForFunction(() => !!window.__nexoEngine?.scene?.activeCamera, undefined, { timeout: 300000, polling: 500 });
await page.waitForTimeout(5000);

// --- L1/L2: every kind builds geometry ------------------------------------
await page.evaluate(() => window.__nexoStore.getState().select(null));
const KINDS = ['wedge', 'hexagon', 'pyramid', 'torusKnot', 'tube', 'staircase', 'rock', 'tree', 'pineTree', 'bush', 'house', 'arch', 'pillar', 'fence'];
const built = await page.evaluate(async (kinds) => {
  const engine = window.__nexoEngine;
  const store = window.__nexoStore;
  const out = [];
  for (const kind of kinds) {
    // No parent: a compound prop must stand on its own, not inherit a selection.
    const id = store.getState().addEntity(kind, null);
    await new Promise((r) => setTimeout(r, 220));
    const handle = engine.sync.getHandle(id);
    const mesh = engine.sync.getMesh(id);
    const parts = engine.sync.descendantMeshes(id);
    const entities = store.getState().doc.entities;
    const entity = entities.find((e) => e.id === id);
    out.push({
      kind,
      hasMesh: !!mesh,
      vertices: mesh ? mesh.getTotalVertices() : 0,
      parts: parts.length,
      partsWithMaterial: parts.filter((p) => !!p.material).length,
      materialNames: [...new Set(parts.map((p) => p.material?.name).filter(Boolean))].slice(0, 4),
      visible: !!mesh && mesh.isVisible && mesh.visibility > 0,
      mono: !!handle?.mesh,
      position: entity ? entity.transform.position.map((v) => Number(v.toFixed(2))) : null,
    });
  }
  return out;
}, KINDS);

for (const item of built) {
  ok(`L1 ${item.kind} builds geometry`, item.hasMesh && item.vertices > 0, `${item.vertices} verts · ${item.parts} part(s)`);
}
const unshaded = built.filter((b) => b.partsWithMaterial !== b.parts);
ok('L2 every prop part is shaded', unshaded.length === 0, unshaded.map((u) => `${u.kind}:${u.partsWithMaterial}/${u.parts}`).join(', '));
const signedProps = built.filter((b) => ['tree', 'house', 'pineTree'].includes(b.kind));
ok(
  'L2b props use their signed material palette',
  signedProps.every((b) => b.materialNames.some((n) => /mat_prop_/.test(n))),
  signedProps.map((b) => `${b.kind}:${b.materialNames.join('+')}`).join(' | ').slice(0, 220),
);
await shot('l1-all-kinds');

// --- L3: palette adds and frames ------------------------------------------
await page.evaluate(() => document.querySelector('[data-nexo-action="quick-add"]')?.click());
await page.waitForTimeout(600);
const palette = await page.evaluate(() => {
  const el = document.querySelector('.quick-add');
  if (!el) return { open: false };
  const items = [...el.querySelectorAll('.quick-add-item')].map((b) => b.querySelector('.quick-add-label')?.textContent);
  const total = el.querySelectorAll('.quick-add-item').length;
  const input = el.querySelector('input');
  // React controls this input: go through the native setter or the component
  // never sees the change (and the list keeps showing Props).
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, 'house');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return { open: true, items, total };
});
ok('L3a palette opens from the viewport', palette.open);
ok('L3b palette lists the node library', (palette.total ?? 0) >= 9, `${palette.total} entries in Props (${palette.items?.length} after filtering)`);
await page.waitForTimeout(500);
await shot('l3-palette-search');
const before = await page.evaluate(() => window.__nexoStore.getState().doc.entities.length);
await page.evaluate(() => document.querySelector('.quick-add-item')?.click());
await page.waitForTimeout(3500);
const after = await page.evaluate(() => {
  const store = window.__nexoStore.getState();
  const engine = window.__nexoEngine;
  const id = store.primaryId;
  const mesh = engine.sync.getMesh(id);
  const p = mesh?.getAbsolutePosition();
  const cam = engine.camera;
  return {
    count: store.doc.entities.length,
    id,
    dist: p ? Number(Math.hypot(cam.position.x - p.x, cam.position.y - p.y, cam.position.z - p.z).toFixed(2)) : null,
    radius: Number(cam.radius.toFixed(2)),
    kind: store.doc.entities.find((e) => e.id === id)?.mesh.primitive,
  };
});
ok('L3c palette click adds one node', after.count === before + 1, `${before} → ${after.count} (${after.kind})`);
ok('L3d palette node is framed', after.dist !== null && after.dist < after.radius * 2.4, `dist ${after.dist} / radius ${after.radius}`);
await shot('l3-palette-added');

// --- L4: mixed scene renders cleanly --------------------------------------
const clean = errs.filter((e) => !/favicon|Download the React|WebGPU|GPUAdapter|deprecat/i.test(e));
ok('L4 no console errors', clean.length === 0, clean.slice(0, 3).join(' | '));

await browser.close();
const passed = results.filter((r) => r.pass).length;
console.log(`\nSUITE L ${passed}/${results.length}`);
fs.writeFileSync(`${OUT}/suiteL.json`, JSON.stringify(results, null, 2));
process.exit(passed === results.length ? 0 : 1);
