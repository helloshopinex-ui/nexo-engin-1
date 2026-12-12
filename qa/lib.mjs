/**
 * Shared Playwright harness for the Kosmos Engine QA suites.
 *
 * Everything here is written for a software-rendered (SwiftShader) WebGL2 page
 * that runs at 1–20 fps: no Playwright actionability waits, no network idle
 * assumptions after boot, and every click is dispatched from inside the page.
 */
import fs from 'node:fs';

export const OUT = '/home/user/qa';
export const BASE = process.env.NEXO_URL || 'http://127.0.0.1:5173/';

export async function setup({ width = 1440, height = 900 } = {}) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const ctx = await browser.newContext({ viewport: { width, height }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 240)); });
  page.on('pageerror', (e) => errs.push('PAGEERROR: ' + e.message.split('\n')[0]));
  const cdp = await ctx.newCDPSession(page);

  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, 'base64'));
  };

  /** DOM click: bypasses Playwright actionability, which stalls on a 3 fps page. */
  // A software-rendered frame can take 20 s on this box (the engine logs its own
  // stalls), and a *click* waited on with waitForFunction is starved by the same
  // long frames. The default budget is generous for that reason.
  const click = async (sel, { nth = 0, timeout = 60000, text } = {}) => {
    const handle = await page.waitForFunction(
      ({ sel, nth, text }) => {
        const nodes = [...document.querySelectorAll(sel)].filter((el) => !text || (el.textContent || '').includes(text));
        const el = nodes[nth];
        if (!el) return false;
        el.scrollIntoView({ block: 'center' });
        return true;
      },
      { sel, nth, text },
      { timeout, polling: 200 },
    );
    await handle.dispose();
    await page.evaluate(
      ({ sel, nth, text }) => {
        const nodes = [...document.querySelectorAll(sel)].filter((el) => !text || (el.textContent || '').includes(text));
        nodes[nth].click();
      },
      { sel, nth, text },
    );
  };

  const fill = async (sel, value) => {
    // 20 s was too tight on a loaded box; these are ordinary form fills.
    await page.waitForSelector(sel, { timeout: 90000 });
    await page.evaluate(
      ({ sel, value }) => {
        const el = document.querySelector(sel);
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        // Number fields commit on blur/Enter, so focus first and blur after.
        el.focus();
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        el.blur();
      },
      { sel, value },
    );
  };

  /** Dispatches a keydown; combos look like "Control+s" or "Delete". */
  const key = async (combo) => {
    await page.evaluate((c) => {
      const parts = c.split('+');
      const k = parts.pop();
      const mods = { ctrlKey: parts.some((p) => /ctrl|control/i.test(p)), shiftKey: parts.some((p) => /shift/i.test(p)), altKey: parts.some((p) => /alt/i.test(p)) };
      for (const target of [document, window]) {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, ...mods, bubbles: true }));
      }
    }, combo);
  };

  const step = async (name, fn) => {
    try {
      const value = await fn();
      console.log('OK  ', name, value === undefined ? '' : `→ ${typeof value === 'string' ? value : JSON.stringify(value)}`);
      return { ok: true, value };
    } catch (e) {
      console.log('FAIL', name, '::', (e.message || String(e)).split('\n')[0]);
      return { ok: false, error: e.message };
    }
  };

  const expect = (cond, message) => { if (!cond) throw new Error(message); };

  return { browser, ctx, page, cdp, shot, click, fill, key, step, errs, expect };
}

/** Signs up a throwaway account and opens a fresh starter-scene project. */
export async function signInAndCreateProject(page, click, waitMs = 5000) {
  // Cold Vite boots can spend >30 s transforming the app graph on a slow box;
  // a 30 s default turns a working app into an "ABORT page.goto" flake.
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForSelector('.auth-screen', { timeout: 180000 });
  // QA runs on the *local* account path: no network, no Supabase dependency, and
  // a real persisted session (it survives reloads, unlike the dev harness).
  // The cloud path is covered separately by suite D/E.
  const usedLocal = await page.evaluate(async () => {
    const tab = document.querySelector('[data-auth-mode="local"]');
    if (!tab) return false;
    tab.click();
    return true;
  });
  if (!usedLocal) throw new Error('local account tab missing from the auth screen');
  await page.waitForTimeout(300);
  await click('button', { text: 'Create account' });
  await page.waitForSelector('#auth-name', { timeout: 120000 });
  await page.fill('#auth-name', 'QA Studio');
  await page.fill('#auth-workspace', 'QA Workspace');
  await page.fill('#auth-email', 'qa@studio.local');
  await page.fill('#auth-password', 'Sup3rSecret!pass');
  await click('button[type=submit]');
  // An existing local account answers "already exists" — sign in instead.
  const existed = await page.waitForFunction(
    () => !!document.querySelector('.hub') || /already exists/i.test(document.querySelector('.error-banner')?.textContent ?? ''),
    undefined,
    { timeout: 45000, polling: 300 },
  ).then(() => true).catch(() => false);
  const onHub = await page.evaluate(() => !!document.querySelector('.hub'));
  if (!onHub && existed) {
    await page.evaluate(() => [...document.querySelectorAll('.tab')].find((t) => /sign in/i.test(t.textContent || '') && !t.dataset.authMode)?.click());
    await page.waitForTimeout(300);
    await page.fill('#auth-email', 'qa@studio.local');
    await page.fill('#auth-password', 'Sup3rSecret!pass');
    await click('button[type=submit]');
  }
  await page.waitForSelector('.hub', { timeout: 180000 });
  await click('button', { text: 'Create the starter scene' });
  await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 180000 });
  await page.waitForTimeout(waitMs);
  return 'local-account';
}

/** Waits until the engine has a live scene with meshes and a camera. */
export async function waitForEngine(page, timeout = 45000) {
  await page.waitForFunction(
    () => {
      const e = window.__nexoEngine;
      return !!e && !!e.scene && !!e.scene.activeCamera && e.scene.meshes.length > 0;
    },
    undefined,
    { timeout, polling: 300 },
  );
}
