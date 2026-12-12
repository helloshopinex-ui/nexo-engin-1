/**
 * Smoke (real editor) — the HTML game surface inside the *whole* application.
 *
 * `qa/suiteHtml.mjs` proves the feature deterministically on a harness. This one
 * proves the integration that the harness cannot: the real editor boots (auth →
 * hub → 3D viewport), the "HTML game" centre tab exists, and dropping a file in
 * the real editor opens and runs the game there.
 */
import fs from 'node:fs';
import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';

const { browser, page, cdp, click, errs } = await setup({ width: 1440, height: 900 });
const out = { steps: [] };
const log = (name, detail) => {
  out.steps.push({ name, detail });
  console.log(`${detail === false ? 'FAIL' : 'PASS'}  ${name} → ${detail}`);
};
const waitFor = (selector, timeout = 300000) =>
  page.waitForFunction((sel) => !!document.querySelector(sel), selector, { timeout, polling: 500 });

try {
  out.auth = await signInAndCreateProject(page, click, 8000);
  log('editor boots (auth → hub → viewport)', out.auth);
  await waitFor('.topbar');
  log('top bar present', true);

  // Presence only: clicking the tab re-renders the centre area, which detaches
  // the panel the drop is dispatched to. The store switch below is the same call
  // the tab makes.
  const tab = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.tab')];
    return tabs.find((t) => /html game/i.test(t.textContent ?? ''))?.textContent?.trim() ?? null;
  });
  log('“HTML game” centre tab exists', tab ?? false);

  await page.evaluate(() => window.__nexoStore?.getState?.().setCenterMode('html'));
  await waitFor('[data-testid="html-panel"]', 180000);
  log('panel renders in the real editor', true);

  await page.evaluate(async () => {
    const text = await (await fetch('/qa/fixtures/somudrer-par-ban-realistic-v7.html')).text();
    const file = new File([text], 'somudrer-par-ban-realistic-v7.html', { type: 'text/html' });
    const dt = new DataTransfer();
    dt.items.add(file);
    document
      .querySelector('[data-testid="html-panel"]')
      .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await waitFor('[data-testid="html-frame"]', 180000);

  const frameCheck = await page.evaluate(() => {
    const iframe = document.querySelector('[data-testid="html-frame"]');
    const srcdoc = iframe?.getAttribute('srcdoc') ?? '';
    return {
      frame: !!iframe,
      bridge: srcdoc.includes('__nexo') && srcdoc.includes('NexoHost'),
      game: srcdoc.includes('<canvas id="sea"') || srcdoc.includes('id="sea"'),
      sandbox: iframe?.getAttribute('sandbox') ?? null,
      chars: srcdoc.length,
    };
  });
  const sea = frameCheck.frame && frameCheck.bridge && frameCheck.game && !/allow-same-origin/.test(frameCheck.sandbox ?? '');
  const stored = await page.evaluate(() => ({
    bytes: window.__nexoStore.getState().doc.game.htmlGame?.source?.length ?? 0,
    name: window.__nexoStore.getState().doc.game.htmlGame?.name ?? null,
    fps: window.__nexoStore.getState().perf?.fps ?? null,
    entities: window.__nexoStore.getState().doc.entities.length,
  }));
  log('dropped game runs in the real editor', sea && stored.bytes > 2000 ? `${stored.name} · ${stored.bytes} B` : false);

  // The game's own console.log must reach the editor console in the real app too.
  const consoleLine = await page
    .waitForFunction(
      () => {
        const text = document.querySelector('[data-testid="html-console"]')?.textContent ?? '';
        return /ready|somudrer/i.test(text);
      },
      undefined,
      { timeout: 300000, polling: 500 },
    )
    .then(() => true)
    .catch(() => false);
  log('game console reaches the editor console', consoleLine);

  // And an edit must be savable + applied in the real editor.
  const edited = await page.evaluate(() => {
    const area = document.querySelector('[data-testid="html-source"] textarea');
    if (!area) return false;
    const next = area.value.replace('Realistic v7', 'Realistic v7 EDITED');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, next);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  });
  const armed = await page
    .waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="html-apply"]');
        return !!btn && !btn.disabled;
      },
      undefined,
      { timeout: 180000, polling: 300 },
    )
    .then(() => true)
    .catch(() => false);
  log('Apply & run arms on an unsaved edit', armed);
  await page.evaluate(() => document.querySelector('[data-testid="html-apply"]')?.click());
  const applied = await page
    .waitForFunction(
      () => (document.querySelector('[data-testid="html-frame"]')?.getAttribute('srcdoc') ?? '').includes('EDITED'),
      undefined,
      { timeout: 180000, polling: 400 },
    )
    .then(() => true)
    .catch(() => false);
  log('editing the source and applying it re-runs the game', edited && applied);
  log('3D scene still present behind it', stored.entities > 0 ? `${stored.entities} entities` : false);

  // Let the remounted frame paint before the shot: at ~0.1 fps a screenshot taken
  // immediately after Apply shows the iframe still blank.
  await page.waitForTimeout(20000);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync('/home/user/engine-app/qa/out', { recursive: true });
  fs.writeFileSync('/home/user/engine-app/qa/out/x3-real-editor.png', Buffer.from(data, 'base64'));
  out.screenshot = 'engine-app/qa/out/x3-real-editor.png';
} catch (err) {
  out.error = err.message.split('\n')[0];
  console.log(`ABORT ${out.error}`);
}

const noise = errs.filter((e) => !/favicon|CONTEXT_LOST|Download the React|AudioContext/i.test(e));
out.consoleErrors = noise.slice(0, 6);
console.log(JSON.stringify(out));
await browser.close();
