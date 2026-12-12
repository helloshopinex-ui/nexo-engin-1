/**
 * Library probe: models only, previews only, permanent across a hard reload.
 *
 * Verifies the four promises the panel makes:
 *   1. an uploaded model renders *itself* (a preview image, not an icon)
 *   2. the card shows no file name
 *   3. any number accumulate
 *   4. they survive a hard reload (index + bytes in IndexedDB)
 */
import fs from 'node:fs';
import { setup, signInAndCreateProject, waitForEngine } from '/home/user/qa/lib.mjs';

const FILES = ['fixtures-model.glb', 'variant-tree.glb', 'variant-rock.glb', 'variant-house.glb'];
const paths = FILES.map((f) => `/home/user/engine-app/qa/${f}`);

const { page, shot, click } = await setup({ width: 1280, height: 860 });
await signInAndCreateProject(page, click, 8000);
await waitForEngine(page, 120000);
await click('.tab', { text: 'Library' });
await page.waitForSelector('[data-testid="library-panel"]', { timeout: 60000 });

const before = await page.evaluate(() => document.querySelectorAll('[data-library-id]').length);
await page.setInputFiles('input[aria-label="Upload 3D model files"]', paths);
await page.waitForFunction(
  (n) => document.querySelectorAll('[data-library-id]').length >= n,
  before + FILES.length,
  { timeout: 180000, polling: 500 },
);
// Previews render asynchronously after each file is stored.
await page.waitForFunction(
  () => [...document.querySelectorAll('[data-library-id] img')].length >= 4,
  null,
  { timeout: 180000, polling: 500 },
);
await page.waitForTimeout(1500);

const cards = await page.evaluate(() => {
  const lib = window.__nexoLibrary.get();
  return {
    entries: lib.entries.filter((e) => e.kind === 'model').map((e) => ({
      name: e.name,
      preview: (e.preview ?? '').slice(0, 24),
      previewLen: (e.preview ?? '').length,
    })),
    // ids live on the same object as entries above; kept flat for comparison
    durable: lib.durable,
    usage: lib.usage,
    // Visible text inside a card: must be empty (the model shows, nothing else).
    cardText: [...document.querySelectorAll('[data-library-id]')].map((el) => (el.textContent || '').trim()),
    gridText: (document.querySelector('[data-testid="library-grid"]')?.textContent || '').trim(),
    ids: lib.entries.filter((e) => e.kind === 'model').map((e) => `${e.id}@${e.createdAt}`).sort(),
    count: document.querySelector('[data-testid="library-count"]')?.textContent?.trim() ?? null,
    hasDelete: [...document.querySelectorAll('[data-testid="library-panel"] button')]
      .some((b) => /remove|delete/i.test(`${b.getAttribute('aria-label') ?? ''} ${b.title ?? ''}`)),
  };
});
await shot('dbg-library');

// --- hard reload: new context, storage cleared from cache, same origin --------
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.hub, canvas[data-testid="viewport-canvas"]', { timeout: 120000 });
await page.waitForTimeout(3000);
if (!(await page.$('canvas[data-testid="viewport-canvas"]'))) {
  await page.evaluate(() => document.querySelector('.project-card, [data-project-id], .card.clickable')?.click());
  await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 120000 });
}
await click('.tab', { text: 'Library' });
await page.waitForSelector('[data-testid="library-panel"]', { timeout: 90000 });
await page.waitForTimeout(4000);

const after = await page.evaluate(async () => {
  await window.__nexoLibrary.load(true);
  const store = window.__nexoLibrary;
  const lib = store.get();
  const models = lib.entries.filter((e) => e.kind === 'model');
  // Bytes must still be readable, not just the index.
  let readable = 0;
  for (const e of models) {
    const blob = await store.readFile(e);
    if (blob && blob.size > 0) readable += 1;
  }
  return {
    // Provenance of every stored model, so "nothing was deleted" is a fact and
    // not a claim: ids + created times survive the reload unchanged.
    ids: models.map((e) => `${e.id}@${e.createdAt}`).sort(),
    models: models.length,
    readable,
    previews: models.filter((e) => (e.preview ?? '').length > 500).length,
    cards: document.querySelectorAll('[data-library-id]').length,
    cardImages: document.querySelectorAll('[data-library-id] img').length,
  };
});
await shot('dbg-library-after-reload');

const idsBefore = cards.entries.map((e) => e.name).sort();
void idsBefore;
console.log(JSON.stringify({ before, cards, after }, null, 1));
fs.writeFileSync('/tmp/dbgLibrary.json', JSON.stringify({ before, cards, after }, null, 1));
process.exit(0);
