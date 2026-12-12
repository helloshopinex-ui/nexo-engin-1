import { setup, signInAndCreateProject } from '/home/user/qa/lib.mjs';
const { browser, page, click, errs } = await setup({ width: 1400, height: 900 });
const waitFor = (sel, t=240000) => page.waitForFunction((s)=>!!document.querySelector(s), sel, {timeout:t, polling:400});
await signInAndCreateProject(page, click, 6000);
await waitFor('.topbar');
await page.evaluate(() => window.__nexoStore.getState().setCenterMode('blender'));
await waitFor('[data-testid="blender-panel"]', 120000);
// pair the same way the panel does
await page.evaluate(async () => {
  const code = await fetch('/api/bridge/pairing', { method:'POST', body:'{}' }).then(r=>r.json());
  const tok = await fetch('/api/bridge/pair', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ code: code.code }) }).then(r=>r.json());
  localStorage.setItem('nexo.bridge.token.same-origin', tok.token);
});
await page.waitForTimeout(6000);
const before = await page.evaluate(() => ({
  inspect: !!document.querySelector('[data-testid="blender-inspect"]'),
  status: document.querySelector('[data-testid="blender-status"]')?.textContent,
  empty: !!document.querySelector('[data-testid="blender-empty"]'),
}));
console.log('before click:', JSON.stringify(before));
await page.evaluate(() => document.querySelector('[data-testid="blender-inspect"]')?.click());
await page.waitForTimeout(15000);
const after = await page.evaluate(() => ({
  objs: document.querySelectorAll('[data-testid^="blender-obj-"]').length,
  log: document.querySelector('[data-testid="blender-log"]')?.textContent?.slice(0,300),
  panelText: document.querySelector('[data-testid="blender-panel"]')?.textContent?.slice(0,400),
}));
console.log('after click:', JSON.stringify(after, null, 1));
console.log('errors:', JSON.stringify(errs.filter(e=>!/favicon|CONTEXT_LOST|vite\/client|react-refresh/i.test(e)).slice(0,5)));
await browser.close();
