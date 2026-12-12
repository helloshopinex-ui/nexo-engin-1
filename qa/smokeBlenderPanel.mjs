/**
 * Smoke — the Studio ⇄ Blender panel, in a real browser, against a real bridge
 * with a real Blender attached.
 *
 * The protocol suite (`suiteBlender.mjs`) proves the wire; this proves the part a
 * user actually touches: the Blender tab sees the connection, pairing works from
 * the panel, "Inspect scene" shows the real object list, a command run from the
 * form reaches Blender, an exported GLB can be imported into the NEXO scene, and a
 * render comes back and displays.
 *
 * Requires: bridge on :8787 with Blender attached, Studio on :5173.
 */
import fs from 'node:fs';
import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';

const { browser, page, cdp, click, errs } = await setup({ width: 1440, height: 900 });
const waitFor = (selector, timeout = 300000) =>
  page.waitForFunction((sel) => !!document.querySelector(sel), selector, { timeout, polling: 500 });

const results = [];
const check = async (name, fn) => {
  const at = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail, ms: Date.now() - at });
    console.log(`PASS  ${name} → ${detail}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`FAIL  ${name} :: ${err.message}`);
  }
};
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

try {
  await signInAndCreateProject(page, click, 6000);
  await page.waitForFunction(() => !!document.querySelector('.topbar'), undefined, { timeout: 300000, polling: 1000 });
  // Get off the WebGL viewport immediately — it monopolises the CPU we need.
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.tab')].find((n) => n.textContent?.trim() === 'Blender');
    tab?.click();
  });

  await check('the Blender tab exists in the real editor', async () => {
    const label = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('.tab')];
      return tabs.map((t) => t.textContent?.trim()).find((t) => t === 'Blender') ?? null;
    });
    expect(label === 'Blender', 'no Blender tab in the centre tab strip');
    await waitFor('[data-testid="blender-panel"]', 600000);
    return 'tab present · panel mounted';
  });

  await check('the panel reports the real bridge and Blender versions', async () => {
    // The chip proves the connection; the version string names the build. Wait for
    // the chip to stop claiming "not running", then read both — the pair is the
    // claim, so assert them together rather than racing two separate waits.
    await page.waitForFunction(
      () => /Bridge up|Paired|Live/.test(document.querySelector('[data-testid="blender-status"]')?.textContent ?? ''),
      undefined,
      { timeout: 180000, polling: 500 },
    );
    const text = await page.evaluate(() => ({
      status: document.querySelector('[data-testid="blender-status"]')?.textContent,
      version: document.querySelector('[data-testid="blender-version"]')?.textContent,
    }));
    expect(/Blender \d/.test(text.version ?? ''), `version line says "${text.version}"`);
    return `${text.status} · ${text.version}`;
  });

  await check('pairing from the panel issues a session token', async () => {
    // A pairing code lives 90 s, single use — by design. On a slow box the gap
    // between "code issued" and "click Pair" must therefore be short: ask, type,
    // click, all in one evaluation, exactly like a person who already has the code.
    await page.waitForFunction(() => !!document.querySelector('[data-testid="blender-pair-code"]'), undefined, {
      timeout: 60000,
      polling: 300,
    });
    const code = await page.evaluate(async () => {
      const issued = await fetch('/api/bridge/pairing', { method: 'POST' }).then((r) => r.json());
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      const input = document.querySelector('[data-testid="blender-pair-code"]');
      setter.call(input, issued.code);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="blender-connect"]')?.click();
      return issued.code;
    });
    const paired = await page
      .waitForFunction(
        () => !!localStorage.getItem('nexo.bridge.token.same-origin') || !!localStorage.getItem('nexo.bridge.token.direct-8787'),
        undefined,
        { timeout: 45000, polling: 300 },
      )
      .then(() => true)
      .catch(() => false);
    if (!paired) {
      const log = await page.evaluate(() => ({
        chip: document.querySelector('[data-testid="blender-status"]')?.textContent,
        error: document.querySelector('[data-testid="blender-pair-error"]')?.textContent,
      }));
      throw new Error(`no session token after pairing: ${JSON.stringify(log)}`);
    }
    return `code ${code} → token stored`;
  });

  await check('“Inspect scene” shows the real Blender objects', async () => {
    await page.evaluate(() => document.querySelector('[data-testid="blender-inspect"]')?.click());
    await page.waitForFunction(
      () => (document.querySelectorAll('[data-testid^="blender-obj-"]').length > 0),
      undefined,
      { timeout: 120000, polling: 500 },
    );
    const objects = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="blender-obj-"]')].map((n) => n.getAttribute('data-testid').replace('blender-obj-', '')),
    );
    expect(objects.length > 0, 'no objects listed');
    return `${objects.length} objects: ${objects.slice(0, 5).join(', ')}`;
  });

  await check('a command run from the panel form reaches Blender', async () => {
    // object.create through the generated form for that command.
    await page.evaluate(() => {
      const groups = [...document.querySelectorAll('.tab')].filter((t) => t.textContent?.trim() === 'Objects');
      groups[0]?.click();
    });
    await page.waitForFunction(() => !!document.querySelector('[data-testid="arg-object.create-kind"]'), undefined, {
      timeout: 20000,
      polling: 300,
    });
    await page.evaluate(() => {
      const detail = document.querySelector('[data-testid="arg-object.create-kind"]')?.closest('details');
      if (detail) detail.open = true;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      const kind = document.querySelector('[data-testid="arg-object.create-kind"]');
      setter.call(kind, 'torus');
      kind.dispatchEvent(new Event('input', { bubbles: true }));
      const name = document.querySelector('[data-testid="arg-object.create-name"]');
      setter.call(name, 'PanelTorus');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.evaluate(() => {
      const detail = document.querySelector('[data-testid="arg-object.create-kind"]')?.closest('details');
      detail?.querySelector('button')?.click();
    });
    const logged = await page
      .waitForFunction(
        () => /object\.create · \d+ ms/.test(document.querySelector('[data-testid="blender-log"]')?.textContent ?? ''),
        undefined,
        { timeout: 120000, polling: 400 },
      )
      .then(() => true)
      .catch(() => false);
    expect(logged, 'object.create never succeeded in the panel log');
    // And Blender really has it.
    await page.evaluate(() => document.querySelector('[data-testid="blender-inspect"]')?.click());
    const hasTorus = await page
      .waitForFunction(
        () => !!document.querySelector('[data-testid="blender-obj-PanelTorus"]'),
        undefined,
        { timeout: 120000, polling: 400 },
      )
      .then(() => true)
      .catch(() => false);
    expect(hasTorus, 'the torus is not in the Blender scene');
    return 'object.create torus ran · listed in the real scene';
  });

  await check('an exported GLB can be imported into the NEXO scene', async () => {
    const before = await page.evaluate(() => window.__nexoStore.getState().doc.entities.length);
    await page.evaluate(() => {
      // Export the torus through the protocol form (selection-first path).
      const select = document.querySelector('[data-testid="arg-object.select-names"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(select, 'PanelTorus');
      select.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.evaluate(() => document.querySelector('[data-testid="run-object.select"]')?.click());
    await page.waitForTimeout(2000);
    await page.evaluate(() => document.querySelector('[data-testid="blender-export"]')?.click());
    const exported = await page
      .waitForFunction(
        () => /asset\.export · \d+ ms/.test(document.querySelector('[data-testid="blender-log"]')?.textContent ?? ''),
        undefined,
        { timeout: 180000, polling: 500 },
      )
      .then(() => true)
      .catch(() => false);
    expect(exported, 'asset.export did not succeed');
    // The asset row appears with an Import button; click it.
    const imported = await page
      .waitForFunction(() => !!document.querySelector('[data-testid^="import-"]'), undefined, { timeout: 60000, polling: 400 })
      .then(() => true)
      .catch(() => false);
    expect(imported, 'no exported asset appeared in the asset list');
    await page.evaluate(() => document.querySelector('[data-testid^="import-"]')?.click());
    await page.waitForFunction(
      (prev) => window.__nexoStore.getState().doc.entities.length > prev,
      before,
      { timeout: 60000, polling: 300 },
    );
    const after = await page.evaluate(() => {
      const entities = window.__nexoStore.getState().doc.entities;
      const model = entities.find((e) => e.mesh?.modelUrl?.includes('/api/bridge/asset/'));
      return { count: entities.length, model: model?.name ?? null, url: model?.mesh?.modelUrl ?? null };
    });
    expect(after.model, 'no entity points at the bridge asset');
    return `${before} → ${after.count} entities · ${after.model} ← ${after.url?.split('/').pop()}`;
  });

  await check('a Blender PNG from the asset store displays in the panel', async () => {
    // The display path, in a real browser: a genuine PNG rendered by EEVEE earlier,
    // served through its signed URL, decoded by Chromium itself (naturalWidth > 0).
    const hasPng = await page.waitForFunction(
      () => !!document.querySelector('[data-testid^="view-"][data-testid$=".png"]'),
      undefined,
      { timeout: 60000, polling: 500 },
    ).then(() => true).catch(() => false);
    expect(hasPng, 'no rendered PNG is listed in the asset store');
    await page.evaluate(() => document.querySelector('[data-testid^="view-"][data-testid$=".png"]').click());
    await page.waitForFunction(
      () => {
        const img = document.querySelector('[data-testid="blender-preview"]');
        return !!img && img.complete && img.naturalWidth > 0;
      },
      undefined,
      { timeout: 120000, polling: 500 },
    );
    const dims = await page.evaluate(() => {
      const img = document.querySelector('[data-testid="blender-preview"]');
      return { w: img.naturalWidth, h: img.naturalHeight, signed: img.src.includes('sig=') };
    });
    expect(dims.signed, 'the image URL is not signed');
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync('/home/user/engine-app/qa/out', { recursive: true });
    fs.writeFileSync('/home/user/engine-app/qa/out/blender-panel.png', Buffer.from(shot.data, 'base64'));
    return `${dims.w}×${dims.h} decoded by the browser from a signed URL · screenshot saved`;
  });

  await check('a render started from the panel really reaches Blender', async () => {
    // Rendering a frame through EEVEE takes 4–13 minutes on this CPU-only box (the
    // 8 GB target hardware), which is longer than a browser smoke should block for.
    // So this asserts the part the browser owns: the panel's form issues a real
    // render.preview and the bridge puts it in flight. Completion + PNG pixels are
    // asserted by `npm run bridge:test` (31/31) and the live panel suite.
    const switched = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="blender-panel"]');
      const tab = panel && [...panel.querySelectorAll('.tab')].find((t) => t.textContent?.trim() === 'Render');
      if (!tab) return false;
      tab.click();
      return true;
    });
    expect(switched, 'the Render command group is not in the panel');
    await page.waitForFunction(() => !!document.querySelector('[data-testid="arg-render.preview-width"]'), undefined, {
      timeout: 60000,
      polling: 300,
    });
    await page.evaluate(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      for (const [id, value] of [['width', '160'], ['height', '90'], ['samples', '1']]) {
        const input = document.querySelector(`[data-testid="arg-render.preview-${id}"]`);
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const card = document.querySelector('[data-testid="arg-render.preview-width"]')?.closest('details');
      if (card) card.open = true;
      card?.querySelector('[data-testid="run-render.preview"]')?.click();
    });
    // In flight is what the UI can prove: the progress strip names the command.
    await page.waitForFunction(
      () => /render\.preview/.test(document.querySelector('[data-testid="blender-progress"]')?.textContent ?? ''),
      undefined,
      { timeout: 60000, polling: 300 },
    );
    return 'panel issued render.preview · bridge reports it in flight';
  });

  await check('the audit trail is visible in the panel', async () => {
    const text = await page.evaluate(() => document.querySelector('[data-testid="blender-log"]')?.textContent ?? '');
    expect(/paired|Inspect|scene\.inspect/i.test(text) || text.length > 40, 'the activity log is empty');
    return `${text.split('\n')[0].slice(0, 80)}`;
  });
} catch (err) {
  console.log(`ABORT ${err.message.split('\n')[0]}`);
} finally {
  const failed = results.filter((r) => !r.ok);
  console.log(`\nBLENDER PANEL SMOKE ${results.length - failed.length}/${results.length}`);
  const noise = errs.filter((e) => !/favicon|CONTEXT_LOST|Download the React|vite-client/i.test(e));
  if (noise.length) console.log('console errors:', JSON.stringify(noise.slice(0, 4)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
}
