/**
 * Suite J — realism pass regression.
 *
 * Covers the four things the user asked for in this round:
 *   J1 objects created through the UI are framed and visible (the "nothing in
 *      the viewport" bug),
 *   J2 the physical sun actually drives colour + intensity (presets),
 *   J3 water exists, reflects, and has buoyancy physics wired to Havok,
 *   J4 the brand is white and no blue accent remains anywhere in the UI.
 */
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const results = [];
const ok = (name, pass, note = '') => {
  results.push({ name, pass, note });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${note ? ` — ${note}` : ''}`);
};

const { page, click, browser, shot } = await setup({ width: 1180, height: 800 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.split('\n')[0]));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
await page.waitForTimeout(6000);

// --- J1: add via the store exactly like the UI does, camera must follow -----
const added = await page.evaluate(() => {
  const store = window.__nexoStore;
  const engine = window.__nexoEngine;
  const before = engine.camera.target.clone();
  const id = store.getState().addEntity('sphere');
  return { id, before: [before.x, before.y, before.z], focusRequest: store.getState().focusRequest?.id ?? null };
});
ok('J1a addEntity creates a focus request', added.focusRequest === added.id, added.id);
await page.waitForTimeout(4500);
const framed = await page.evaluate((id) => {
  const engine = window.__nexoEngine;
  const mesh = engine.sync.getMesh(id);
  const cam = engine.camera;
  const p = mesh.getAbsolutePosition();
  const dist = Math.hypot(cam.position.x - p.x, cam.position.y - p.y, cam.position.z - p.z);
  return { mesh: !!mesh, dist: Number(dist.toFixed(2)), radius: Number(cam.radius.toFixed(2)) };
}, added.id);
ok('J1b new object is on camera', framed.mesh && framed.dist < framed.radius * 1.6, JSON.stringify(framed));

// The object must actually be inside the frustum, not merely near the target.
const visible = await page.evaluate((id) => {
  const engine = window.__nexoEngine;
  const mesh = engine.sync.getMesh(id);
  return engine.scene.isActiveMesh(mesh) && mesh.isVisible && mesh.visibility > 0;
}, added.id);
ok('J1c new mesh is rendered', visible);
await shot('j1-added-object');

// --- J2: physical sun presets ----------------------------------------------
const sunBefore = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return { dir: e.lighting.sun.direction.asArray(), intensity: e.lighting.sun.intensity };
});
await page.evaluate(() => window.__nexoSetEnv({ sunAnchor: true, sunElevation: 6, sunAzimuth: 250, sunKelvin: 3200, weather: 'clear' }));
await page.waitForTimeout(5000);
const sunset = await page.evaluate(() => {
  const e = window.__nexoEngine;
  const s = e.lighting.getSunState();
  return {
    dir: e.lighting.sun.direction.asArray(),
    intensity: e.lighting.sun.intensity,
    elevation: s.elevationDeg,
    kelvin: s.kelvin,
    color: s.color,
    lux: s.lux,
    exposure: e.postfx.pipeline.imageProcessing.exposure,
  };
});
ok('J2a sun direction follows the anchored elevation', sunset.elevation === 6 && sunset.dir[1] < -0.05, `dir.y=${sunset.dir[1].toFixed(2)}`);
ok('J2b low sun is warmer (red > blue)', sunset.color[0] > sunset.color[2] + 0.05, sunset.color.map((c) => c.toFixed(2)).join('/'));
ok('J2c sun intensity dropped from noon', sunset.intensity < sunBefore.intensity * 0.75, `${sunBefore.intensity.toFixed(2)} → ${sunset.intensity.toFixed(2)}`);
ok('J2d auto-exposure compensates', sunset.exposure > 1.15, `exposure ${sunset.exposure.toFixed(2)}`);

await page.evaluate(() => window.__nexoSetEnv({ sunElevation: 48, sunAzimuth: 132, sunKelvin: 5900 }));
await page.waitForTimeout(4000);

// --- J3: water --------------------------------------------------------------
const water = await page.evaluate(() => {
  const store = window.__nexoStore;
  const id = store.getState().addEntity('water');
  store.getState().updateTransform(id, { position: [0, -0.4, 0], scale: [0.5, 1, 0.5] });
  return id;
});
await page.waitForTimeout(6000);
const waterState = await page.evaluate((id) => {
  const e = window.__nexoEngine;
  const mesh = e.sync.getMesh(id);
  const status = e.water.getStatus();
  const mat = mesh?.material;
  return {
    mesh: !!mesh,
    materialName: mat?.name ?? null,
    isWater: /water/i.test(mat?.name ?? ''),
    reflection: !!mat?.reflectionTexture,
    refraction: !!mat?.refractionTexture,
    status,
  };
}, water);
ok('J3a water entity has a WaterMaterial', waterState.isWater && waterState.materialName.startsWith('water_'), waterState.materialName ?? 'none');
ok('J3b reflection + refraction targets are live', waterState.reflection && waterState.refraction, JSON.stringify(waterState.status));
ok('J3c water system reports a surface', waterState.status.surfaces >= 1, `${waterState.status.surfaces} surface(s)`);

const floatPhysics = await page.evaluate((id) => {
  const e = window.__nexoEngine;
  const entity = e.settings.entities.find((x) => x.id === id);
  return {
    buoyancy: entity?.water?.buoyancy,
    density: entity?.water?.density,
    drag: entity?.water?.drag,
    waveHeight: entity?.water?.waveHeight,
    floaters: e.water.listFloating().length,
    solver: typeof e.physics.forEachBody === 'function' && typeof e.physics.applyForce === 'function',
  };
}, water);
ok('J3d buoyancy physics is configured', floatPhysics.buoyancy === true && floatPhysics.density === 1000, JSON.stringify(floatPhysics));
ok('J3e physics solver bridge is present', floatPhysics.solver === true);
await shot('j3-water');

// --- J4: branding -----------------------------------------------------------
const brand = await page.evaluate(() => {
  const mark = document.querySelector('.brand .mark') || document.querySelector('img[src*="nexo-mark"]');
  const svg = document.querySelector('.brand .mark');
  const style = mark ? getComputedStyle(mark) : null;
  // Scan every computed colour in the chrome for a blue-dominant accent.
  const blues = [];
  for (const el of document.querySelectorAll('.topbar *, .panel *')) {
    const cs = getComputedStyle(el);
    for (const prop of ['color', 'backgroundColor', 'borderTopColor']) {
      const v = cs[prop];
      const m = v.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!m) continue;
      const [r, g, b] = [+m[1], +m[2], +m[3]];
      if (b > 140 && b - r > 55 && b - g > 25) blues.push(`${el.className || el.tagName}:${prop}:${v}`);
    }
  }
  return { src: mark?.getAttribute('src') ?? null, filter: style?.filter ?? null, blues: blues.slice(0, 8) };
});
const svgText = await page.evaluate(() => fetch('/nexo-mark-white.svg').then((r) => r.text()));
ok('J4a logo asset is white', /fill="#ffffff"/.test(svgText), brand.src ?? 'no mark');
ok('J4b shell has no blue accent colour', brand.blues.length === 0, brand.blues.join(' | ') || 'clean');

// The new node palette is chrome too: open it and scan it the same way.
await page.evaluate(() => document.querySelector('[data-nexo-action="quick-add"]')?.click());
await page.waitForTimeout(900);
const paletteBlues = await page.evaluate(() => {
  const blues = [];
  for (const el of document.querySelectorAll('.quick-add *, .vp-add-btn')) {
    const cs = getComputedStyle(el);
    for (const prop of ['color', 'backgroundColor', 'borderTopColor', 'borderColor']) {
      const m = cs[prop].match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!m) continue;
      const [r, g, b] = [+m[1], +m[2], +m[3]];
      if (b > 140 && b - r > 55 && b - g > 25) blues.push(`${el.className || el.tagName}:${prop}:${cs[prop]}`);
    }
  }
  return blues.slice(0, 8);
});
ok('J4c quick-add palette is graphite', paletteBlues.length === 0, paletteBlues.join(' | ') || 'clean');
await page.evaluate(() => document.querySelector('.quick-add .icon-btn')?.click());
await page.waitForTimeout(300);

// --- console health ---------------------------------------------------------
const fatal = errors.filter((e) => !/ResizeObserver|WebGPU|No available adapters/i.test(e));
ok('J5 no page errors', fatal.length === 0, fatal.slice(0, 3).join(' | ') || 'clean');

const passed = results.filter((r) => r.pass).length;
console.log(`\nSuite J: ${passed}/${results.length} OK`);
await browser.close();
process.exit(passed === results.length ? 0 : 1);
