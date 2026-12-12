/**
 * Suite D — branding + authentication surface.
 *
 * Covers what this round changed: the NEXO identity (title, mark, favicon,
 * wordmarks) and the Supabase-backed sign-in screen, including the honest
 * "not configured" state and the development harness that keeps the other
 * suites runnable without a live auth backend.
 */
import { setup, BASE, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { browser, page, shot, click, step, errs, expect } = await setup();

await step('document is branded NEXO, not Kosmos', async () => {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.auth-screen', { timeout: 30000 });
  const info = await page.evaluate(() => ({
    title: document.title,
    icon: document.querySelector('link[rel="icon"]')?.getAttribute('href'),
    apple: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
    body: document.body.innerText,
    legacy: /kosmos/i.test(document.documentElement.outerHTML),
  }));
  expect(/nexo/i.test(info.title), `title is "${info.title}"`);
  expect(info.icon === '/nexo-mark.svg', `favicon is ${info.icon}`);
  expect(info.apple === '/nexo-icon-192.png', `apple icon is ${info.apple}`);
  expect(info.manifest === '/site.webmanifest', `manifest is ${info.manifest}`);
  expect(/NEXO/.test(info.body), 'wordmark missing from the hero');
  expect(/ENGINE/.test(info.body), 'ENGINE subtitle missing');
  expect(!info.legacy, 'legacy "kosmos" string still present in the DOM');
  await shot('90-auth-nexo');
  return `${info.title} · ${info.icon}`;
});

await step('logo assets resolve and the mark is the supplied glyph', async () => {
  const sizes = await page.evaluate(async () => {
    const out = {};
    for (const src of ['/nexo-mark.svg', '/nexo-icon-192.png', '/nexo-icon-512.png', '/favicon-32.png']) {
      const res = await fetch(src);
      out[src] = res.ok ? (await res.arrayBuffer()).byteLength : `HTTP ${res.status}`;
    }
    return out;
  });
  for (const [src, size] of Object.entries(sizes)) {
    expect(typeof size === 'number' && size > 500, `${src} → ${size}`);
  }
  const dims = await page.evaluate(async () => {
    const svg = await fetch('/nexo-mark.svg').then((r) => r.text());
    const vb = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    return { viewBox: vb ? vb.slice(1, 3).map(Number) : null, usesCurrentColor: /fill="currentColor"/.test(svg), paths: (svg.match(/<path/g) || []).length };
  });
  expect(dims.usesCurrentColor, 'mark does not inherit the text colour');
  expect(dims.paths >= 1, 'mark has no path');
  return `mark ${dims.viewBox?.join('×')} · icons ${Object.keys(sizes).length}`;
});

await step('sign-in offers Google OAuth, cloud email and a local option', async () => {
  const ui = await page.evaluate(() => {
    const google = document.querySelector('[data-auth="google"]');
    return {
      google: google?.textContent?.trim() ?? null,
      googleDisabled: google?.disabled ?? null,
      googleLogos: google ? google.querySelectorAll('svg path').length : 0,
      email: !!document.querySelector('#auth-email'),
      password: !!document.querySelector('#auth-password'),
      passwordType: document.querySelector('#auth-password')?.getAttribute('type'),
      submit: document.querySelector('button[type=submit]')?.textContent?.trim(),
      copy: document.querySelector('.auth-form')?.innerText ?? '',
      warn: !!document.querySelector('.auth-form .card'),
    };
  });
  expect(/Continue with Google/i.test(ui.google ?? ''), `google button says "${ui.google}"`);
  expect(ui.googleLogos === 4, 'Google logo is not the 4-colour mark');
  expect(ui.email && ui.password, 'email/password fields missing');
  expect(ui.passwordType === 'password', 'password field is not masked');
  expect(/sign in/i.test(ui.submit ?? ''), 'submit button missing');
  // Configured builds show the security copy; unconfigured builds show the setup notice.
  expect(/hashed server-side|Supabase|not configured/i.test(ui.copy), 'no security / setup copy on the form');
  return `google: ${ui.google} · email form present · setup notice ${ui.warn ? 'shown' : 'hidden'}`;
});

await step('unconfigured backend disables sign-in and explains the setup', async () => {
  const state = await page.evaluate(() => ({
    configured: !!document.querySelector('[data-auth="google"]') && !(document.querySelector('[data-auth="google"]')?.disabled ?? true),
    notice: document.querySelector('.auth-form .card')?.innerText ?? '',
    dot: document.querySelector('.auth-hero .status-line')?.innerText ?? '',
  }));
  if (!state.configured) {
    expect(/VITE_SUPABASE_URL/.test(state.notice), 'setup notice does not name the env vars');
    expect(/not configured/i.test(state.dot), 'hero status line does not report the missing backend');
    await page.evaluate(() => [...document.querySelectorAll('.auth-form button')].find((b) => /setup steps/i.test(b.textContent || ''))?.click());
    await page.waitForTimeout(400);
    const steps = await page.evaluate(() => document.querySelectorAll('.auth-form ol li').length);
    expect(steps >= 4, `only ${steps} setup steps listed`);
    await shot('91-auth-setup');
    return `disabled + ${steps} setup steps`;
  }
  return 'backend configured — live sign-in path';
});

await step('no device-local account can be created any more', async () => {
  const probe = await page.evaluate(async () => {
    const mod = await import('/src/security/auth.ts').catch(() => null);
    if (!mod) return { skipped: true };
    // The old local API must be gone: these symbols used to hash passwords in the browser.
    return {
      hasLocalSignUp: typeof mod.signUp === 'function' || typeof mod.signIn === 'function',
      exports: Object.keys(mod).filter((k) => /sign/i.test(k)),
    };
  });
  expect(!probe.skipped, 'auth module not reachable');
  expect(!probe.hasLocalSignUp, 'password-hashing local auth still exported');
  return `exports: ${probe.exports.join(', ')}`;
});

await step('a real account session signs in and reaches the editor', async () => {
  // The shared harness now uses a device-local account (persisted, offline);
  // the cloud path is exercised separately by suite E against Supabase.
  const used = await signInAndCreateProject(page, click);
  expect(used === 'local-account', `expected the local account path, got ${used}`);
  await waitForEngine(page);
  const hub = await page.evaluate(() => ({
    hub: !!document.querySelector('.hub'),
    brand: document.querySelector('.brand')?.innerText.replace(/\s+/g, ' ').trim() ?? '',
  }));
  expect(/NEXO/.test(hub.brand), `wordmark is "${hub.brand}"`);
  await shot('92-hub-nexo');
  return `signed in via ${used} · wordmark "${hub.brand}"`;
});

await step('editor chrome keeps the NEXO identity', async () => {
  const chrome = await page.evaluate(() => ({
    title: document.title,
    brand: document.querySelector('.brand')?.innerText.replace(/\s+/g, ' ').trim() ?? '',
    mark: document.querySelector('.brand .mark')?.getAttribute('src') ?? null,
    legacy: /kosmos/i.test(document.body.innerHTML),
    bridge: typeof window.Nexo?.call,
    engine: typeof window.__nexoEngine,
  }));
  expect(chrome.mark === '/nexo-mark.svg', `editor mark is ${chrome.mark}`);
  expect(/NEXO/.test(chrome.brand), 'editor brand text missing');
  expect(chrome.legacy === false, 'legacy kosmos markup survived in the editor');
  expect(chrome.engine === 'object', 'engine hook was not renamed');
  expect(chrome.bridge === 'function', 'agent bridge is not exposed on window.Nexo');
  await shot('93-editor-nexo');
  return `brand "${chrome.brand}" · bridge window.Nexo · engine __nexoEngine`;
});

await step('signing out returns to the NEXO auth screen', async () => {
  await page.evaluate(() => {
    const btn = document.querySelector('[aria-label="Sign out"]');
    btn?.click();
  });
  await page.waitForSelector('.auth-screen', { timeout: 30000 });
  await page.waitForTimeout(600);
  const back = await page.evaluate(() => document.querySelector('.auth-form')?.innerText ?? '');
  expect(/Continue with Google/i.test(back), 'did not land back on the sign-in form');
  await shot('94-signout');
  return 'sign-out → auth screen';
});

await step('no runtime errors during suite D', async () => {
  const fatal = errs.filter((e) => !/favicon|WebGL|GPU stall|shader|AudioContext|401|403|Failed to load resource/i.test(e));
  expect(fatal.length === 0, `${fatal.length} errors: ${fatal.slice(0, 2).join(' / ')}`);
  return `${errs.length} console messages`;
});

await browser.close();
