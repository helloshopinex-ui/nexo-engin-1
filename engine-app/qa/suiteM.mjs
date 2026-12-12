/**
 * Suite M — the 3D library, photo→scene, and the realism pass.
 *
 * A real Chromium, a real IndexedDB, a real reload. It proves:
 *   1. an uploaded GLB is saved in the library, inserted into the scene, and
 *      still there — bytes included — after a full page reload
 *   2. a library card can be dragged into the viewport
 *   3. dropping a photo rebuilds the scene from that photo's own colours
 *   4. the rendered frame is graded (range + spread), not a flat grey card
 */
import fs from 'node:fs';
import path from 'node:path';
import { setup, signInAndCreateProject, waitForEngine, OUT } from '/home/user/qa/lib.mjs';

const ROOT = '/home/user/engine-app';
/** Model ids recorded before a reload, to prove nothing is dropped. */
let libIds = '';
const { browser, page, cdp, click, step, errs, expect } = await setup();

/**
 * Reads the live editor store.
 *
 * Vite serves modules with cache-busting query strings, so `import('/src/…')`
 * from a test can instantiate a *second* copy of the store with different
 * `set` calls than the app. The app exposes its own instance on window for
 * automation, which is what this helper reads.
 */
const store = (fn, arg) =>
  page.evaluate(
    ({ src, arg }) => {
      const mod = window.__nexoStore;
      if (!mod) throw new Error('app store not exposed (window.__nexoStore)');
      return new Function('store', 'arg', `return (${src})(store, arg)`)(mod, arg);
    },
    { src: fn.toString(), arg },
  );

await signInAndCreateProject(page, click, 9000);
// Software rendering boots at 1–7 fps; give the scene time to exist.
await waitForEngine(page, 120000);

// --- 1. upload into the library ---------------------------------------------
const step1 = await step('library tab shows the panel', async () => {
  await click('.tab', { text: 'Library' });
  await page.waitForSelector('[data-testid="library-panel"]', { timeout: 60000 });
  return 'panel open';
});
expect(step1.ok, 'library panel');

const step2 = await step('upload a GLB through the file input', async () => {
  await page.setInputFiles('input[aria-label="Upload 3D model files"]', path.join(ROOT, 'qa/fixtures-model.glb'));
  await page.waitForFunction(() => document.querySelectorAll('[data-library-id]').length > 0, undefined, { timeout: 30000, polling: 300 });
  // The panel renders from the library store; read the *store* too, so a card
  // that renders but was never saved cannot pass this step.
  const savedInfo = await page.evaluate(async () => {
    const mod = await import('/src/state/libraryStore.ts');
    const lib = window.__nexoLibrary;
    const entry = lib.get().entries.find((e) => /fixtures-model/.test(e.name));
    const blob = entry ? await lib.readBlob(entry) : null;
    return { names: lib.get().entries.map((e) => e.name), size: blob?.size ?? 0 };
  });
  expect(savedInfo.names.some((n) => /fixtures-model/.test(n)), JSON.stringify(savedInfo));
  return `${savedInfo.names.join(', ')} · ${savedInfo.size} bytes stored`;
});
expect(step2.ok, 'upload succeeds');

const step4 = await step('clicking the card inserts real meshes', async () => {
  const before = await page.evaluate(() => (window.__nexoEngine?.scene?.meshes ?? []).length);
  // Target the fixture by name: the library also holds assets made by the photo
  // pipeline (its ground texture), and those are not insertable meshes.
  await click('[data-library-name*="fixtures-model"]');
  // glTF parsing plus a mesh upload takes a few seconds on a software renderer;
  // wait for the mesh *count* to grow rather than for a specific name (the loader
  // namespaces imported nodes).
  await page.waitForFunction(
    (n) => (window.__nexoEngine?.scene?.meshes ?? []).length > n,
    before,
    { timeout: 180000, polling: 500 },
  );
  return await page.evaluate((n) => {
    const names = window.__nexoEngine.scene.meshes.map((m) => m.name);
    return `${n} → ${names.length} meshes (${names.slice(-3).join(', ')})`;
  }, before);
});
expect(step4.ok, 'meshes inserted');
await cdp.send('Page.captureScreenshot', { format: 'png' }).then(({ data }) =>
  fs.writeFileSync(path.join(OUT, 'm1-library.png'), Buffer.from(data, 'base64')),
);

// --- 2. persistence across a reload -----------------------------------------
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.hub, canvas[data-testid="viewport-canvas"]', { timeout: 60000 });
await page.waitForTimeout(2500);
if (!(await page.$('canvas[data-testid="viewport-canvas"]'))) {
  // The hub may come back after reload: reopen the QA project.
  await page.evaluate(() => {
    const card = document.querySelector('.project-card, [data-project-id], .card.clickable');
    card?.click();
  });
}
await waitForEngine(page).catch(() => {});
await page.waitForTimeout(1500);
await click('.tab', { text: 'Library' }).catch(() => {});
await page.waitForTimeout(1500);

const step5 = await step('library survives a full reload', async () => {
  const names = await page.evaluate(() =>
    [...document.querySelectorAll('[data-library-id]')].map((c) => c.getAttribute('data-library-name')),
  );
  expect(names.some((n) => /fixtures-model/.test(n ?? '')), `after reload: ${JSON.stringify(names)}`);
  return names.join(', ');
});
expect(step5.ok, 'library persisted');

// --- the library's own promises: models look like themselves -----------------
const step5b = await step('uploaded models show themselves, with no names anywhere', async () => {
  // Any number of models, each one rendered from its own bytes.
  // Several models, uploaded one after another: the grid must hold as many as the
  // user keeps adding, each rendering its own file.
  const more = ['variant-tree.glb', 'variant-rock.glb', 'variant-house.glb'].map((f) => path.join(ROOT, 'qa', f));
  for (const file of more) {
    const beforeCount = await page.evaluate(() => document.querySelectorAll('[data-library-id]').length);
    await page.setInputFiles('input[aria-label="Upload 3D model files"]', file);
    await page.waitForFunction(
      (n) => document.querySelectorAll('[data-library-id]').length >= n,
      beforeCount + 1,
      { timeout: 180000, polling: 500 },
    );
  }
  const expected = await page.evaluate(() => document.querySelectorAll('[data-library-id]').length);
  await page.waitForFunction(
    (n) => document.querySelectorAll('[data-library-id] img').length >= n,
    expected,
    { timeout: 240000, polling: 500 },
  );
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-library-id]')];
    return {
      cards: cards.length,
      withImage: cards.filter((c) => c.querySelector('img')).length,
      // Nothing is printed in a card: the model *is* the card.
      texts: cards.map((c) => (c.textContent || '').trim()).filter(Boolean),
      nameInGrid: /glb|gltf|obj|stl|ply/i.test(document.querySelector('[data-testid="library-grid"]')?.textContent ?? ''),
      // "Never deleted": no control in the panel removes a model.
      hasRemove: [...document.querySelectorAll('[data-testid="library-panel"] button')]
        .some((b) => /remove|delete/i.test(`${b.getAttribute('aria-label') ?? ''} ${b.title ?? ''}`)),
      // Distinct images prove each card renders its own file, not one shared icon.
      distinct: new Set(cards.map((c) => c.querySelector('img')?.getAttribute('src') ?? '')).size,
    };
  });
  expect(info.cards >= 4, `only ${info.cards} cards`);
  expect(info.withImage === info.cards, `${info.withImage}/${info.cards} cards have a preview`);
  expect(info.texts.length === 0, `cards print text: ${JSON.stringify(info.texts)}`);
  expect(!info.nameInGrid, 'a file name is visible in the grid');
  expect(!info.hasRemove, 'the panel can delete a model');
  expect(info.distinct >= 3, `only ${info.distinct} distinct previews`);
  return `${info.cards} cards · ${info.withImage} previews · ${info.distinct} distinct · names 0 · delete 0`;
});
expect(step5b.ok, 'model grid');

const step5c = await step('every model is still there after the reload (ids unchanged)', async () => {
  const info = await page.evaluate(async () => {
    const store = window.__nexoLibrary;
    await store.load(true);
    const models = store.get().entries.filter((e) => e.kind === 'model');
    let readable = 0;
    for (const e of models) {
      const f = await store.readFile(e);
      if (f && f.size > 0) readable += 1;
    }
    return {
      models: models.length,
      readable,
      previews: models.filter((e) => (e.preview ?? '').length > 500).length,
      ids: models.map((e) => e.id).sort().join(','),
      cards: document.querySelectorAll('[data-library-id]').length,
    };
  });
  expect(info.models >= 4, `only ${info.models} models after reload`);
  expect(info.readable === info.models, `${info.readable}/${info.models} blobs readable`);
  expect(info.previews >= 4, `only ${info.previews} previews after reload`);
  expect(info.cards === info.models, `${info.cards} cards for ${info.models} models`);
  libIds = info.ids;
  return `${info.models} models · ${info.readable} readable · ${info.previews} previews · ${info.cards} cards`;
});
expect(step5c.ok, 'library after reload');

const step6 = await step('stored bytes are readable after reload', async () => {
  const info = await page.evaluate(async () => {
    const lib = window.__nexoLibrary;
    const entry = lib.get().entries.find((e) => /fixtures-model/.test(e.name));
    if (!entry) return { ok: false };
    const blob = await lib.readBlob(entry);
    return { ok: !!blob, size: blob?.size ?? 0, type: blob?.type ?? '' };
  });
  expect(info.ok && info.size > 1000, JSON.stringify(info));
  return `${info.size} bytes`;
});
expect(step6.ok, 'bytes persisted');

// --- 3. drag a library card into the viewport --------------------------------
const step7 = await step('dragging a library card into the viewport inserts it', async () => {
  const before = await page.evaluate(() => (window.__nexoEngine?.scene?.meshes ?? []).length);
  const handled = await page.evaluate(() => {
    const card = document.querySelector('[data-library-name*="fixtures-model"]');
    const viewport = document.querySelector('.viewport');
    if (!card || !viewport) return false;
    const dt = new DataTransfer();
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    viewport.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: dt }));
    viewport.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
    return dt.getData('application/x-nexo-library') !== '';
  });
  expect(handled, 'drag payload was not set by the card');
  await page.waitForFunction(
    (n) => (window.__nexoEngine?.scene?.meshes ?? []).length > n,
    before,
    { timeout: 90000, polling: 500 },
  );
  return `${before} → ${await page.evaluate(() => window.__nexoEngine.scene.meshes.length)} meshes`;
});
expect(step7.ok, 'drag insert');

// --- 4. photo → scene -------------------------------------------------------
const step8 = await step('dropping a photo runs the photo pipeline', async () => {
  await page.evaluate(async () => {
    const { requestPhotoScene } = window.__nexoPhotoBus;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const ctx = canvas.getContext('2d');
    const sky = ctx.createLinearGradient(0, 0, 0, 76);
    sky.addColorStop(0, 'rgb(59,107,190)');
    sky.addColorStop(1, 'rgb(150,190,225)');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 320, 80);
    ctx.fillStyle = 'rgb(58,74,58)';
    ctx.beginPath();
    ctx.moveTo(0, 84);
    for (let x = 0; x <= 320; x += 16) ctx.lineTo(x, 74 + Math.sin(x / 40) * 8);
    ctx.lineTo(320, 92);
    ctx.lineTo(0, 92);
    ctx.closePath();
    ctx.fill();
    const sand = ctx.createLinearGradient(0, 90, 0, 200);
    sand.addColorStop(0, 'rgb(160,133,92)');
    sand.addColorStop(1, 'rgb(122,98,66)');
    ctx.fillStyle = sand;
    ctx.fillRect(0, 90, 320, 110);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    requestPhotoScene(new File([blob], 'qa-photo.png', { type: 'image/png' }));
  });
  await page.waitForSelector('[data-testid="photo-import"]', { timeout: 30000 });
  // Wait for the run to *finish*, then confirm it actually changed the document.
  // (The first render shows a static preview, so "no spinner" alone can be true
  // before the pipeline even starts.)
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="photo-import"]');
      return !!el && !el.querySelector('.spinner') && (el.textContent ?? '').includes('Grading:');
    },
    undefined,
    { timeout: 240000, polling: 1000 },
  );
  return 'pipeline finished';
});
expect(step8.ok, 'photo pipeline');

const step9 = await step('the scene matches the photo', async () => {
  const info = await store((s) => {
    const doc = s.getState().doc;
    const env = doc.environment;
    const ground = doc.entities.find((e) => e.mesh.primitive === 'ground');
    return {
      entities: doc.entities.length,
      graded: env.colorGrading === true,
      tone: env.toneMapping,
      kelvin: env.sunKelvin,
      elevation: env.sunElevation,
      sky: env.atmosphericSky,
      fog: env.fogDensity,
      ground: ground?.material?.baseColor ?? null,
      // The photo's own detail on the floor (a texture asset, not a colour).
      groundTex: ground?.material?.textures?.albedo ?? null,
      // The photo's sky, mapped onto the dome.
      skyLen: (env.skyImage ?? '').length,
      dome: !!window.__nexoEngine.scene.meshes.find((m) => m.name === 'photo-sky-dome' && m.material?.albedoTexture),
      props: doc.entities.filter((e) => ['tree', 'bush', 'rock', 'house', 'water', 'pineTree'].includes(e.mesh.primitive)).length,
    };
  });
  expect(info.graded && info.tone === 'ACES', 'scene is not graded');
  expect(info.sky === true && info.fog > 0, 'no physical sky/fog');
  // The photo is the authority on colour. With the photo texture plugged into the
  // floor the tint is white on purpose (PBR multiplies texture × colour), so the
  // check is "the floor carries the photograph", not "the tint is tan".
  expect(!!info.groundTex || (info.ground && info.ground[0] >= info.ground[2]), `ground is not photo-matched: ${JSON.stringify(info.ground)} tex=${info.groundTex}`);
  expect(info.skyLen > 2000, `no photo sky on the environment: ${info.skyLen} chars`);
  expect(info.dome, 'the sky dome is not textured with the photo');
  return info;
});
expect(step9.ok, 'photo match');

await page.waitForTimeout(3000);
await cdp.send('Page.captureScreenshot', { format: 'png' }).then(({ data }) =>
  fs.writeFileSync(path.join(OUT, 'm2-photo-scene.png'), Buffer.from(data, 'base64')),
);

const step10 = await step('the rendered frame is graded, not flat', async () => {
  await click('.tab', { text: 'Viewport' }).catch(() => {});
  await page.waitForTimeout(2500);
  // Measure the *composited* frame: a CDP screenshot is what the user sees.
  // (drawImage() of a WebGL canvas is empty under SwiftShader, so the canvas
  // itself cannot be sampled.)
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, 'm3-frame.png'), Buffer.from(shot.data, 'base64'));
  const stats = await page.evaluate(async (dataUrl) => {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = dataUrl;
    });
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 200;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    // Crop to the viewport region so panel chrome does not dominate the numbers.
    ctx.drawImage(img, img.width * 0.28, img.height * 0.12, img.width * 0.44, img.height * 0.5, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    let min = 255;
    let max = 0;
    const hist = new Array(8).fill(0);
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += l;
      min = Math.min(min, l);
      max = Math.max(max, l);
      hist[Math.min(7, Math.floor(l / 32))] += 1;
    }
    const n = d.length / 4;
    return { mean: sum / n, min, max, bands: hist.filter((h) => h > n * 0.02).length };
  }, `data:image/png;base64,${shot.data}`);
  expect(stats.bands >= 3, `only ${stats.bands} tonal bands — the frame is flat`);
  expect(stats.max - stats.min > 60, `tonal range ${stats.min.toFixed(0)}–${stats.max.toFixed(0)} is too narrow`);
  return `mean luma ${stats.mean.toFixed(1)}, ${stats.bands} bands, ${stats.min.toFixed(0)}–${stats.max.toFixed(0)}`;
});
expect(step10.ok, 'graded frame');

// Page errors are a hard failure: a React key warning today is a duplicated
// object in the hierarchy tomorrow.
console.log('\npage errors:', errs.length ? errs.slice(0, 4) : 'none');
const step11 = await step('no page errors', async () => {
  expect(errs.length === 0, errs.slice(0, 3).join(' | '));
  return 'clean';
});
const all = [step1, step2, step4, step5, step6, step7, step8, step9, step10, step11];
const okCount = all.filter((s) => s.ok).length;
const step11b = await step('a hard reload keeps the very same models (nothing is ever deleted)', async () => {
  // A 30 s default is not a reload budget on a software rasteriser that is still
  // finishing a frame; the assertion is about the stored data, not about speed.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForSelector('.hub, canvas[data-testid="viewport-canvas"]', { timeout: 120000 });
  await page.waitForTimeout(2500);
  if (!(await page.$('canvas[data-testid="viewport-canvas"]'))) {
    await page.evaluate(() => document.querySelector('.project-card, [data-project-id], .card.clickable')?.click());
    await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 120000 });
  }
  await click('.tab', { text: 'Library' }).catch(() => {});
  await page.waitForSelector('[data-testid="library-panel"]', { timeout: 90000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-library-id]').length > 0, null, { timeout: 120000, polling: 500 });
  const ids = await page.evaluate(async () => {
    const store = window.__nexoLibrary;
    await store.load(true);
    return store.get().entries.filter((e) => e.kind === 'model').map((e) => e.id).sort().join(',');
  });
  expect(ids === libIds, `ids changed across reloads: ${ids} vs ${libIds}`);
  return `${ids.split(',').length} models, identical ids`;
});
expect(step11b.ok, 'hard reload');

console.log(`\nSUITE M ${okCount}/${all.length}`);
await browser.close();
process.exit(okCount === all.length ? 0 : 1);
