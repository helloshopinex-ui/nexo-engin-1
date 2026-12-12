import fs from 'node:fs';
import { chromium } from 'playwright';

const OUT = '/home/user/qa';
const args = [
  '--no-sandbox',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-angle=vulkan',
  '--use-vulkan=swiftshader',
  '--enable-unsafe-swiftshader',
  '--disable-vulkan-surface',
];
const browser = await chromium.launch({ args });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 800 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const logs = [];
page.on('pageerror', (e) => logs.push(`PAGEERROR ${e.message.split('\n')[0].slice(0, 300)}`));
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()} ${m.text().slice(0, 300)}`);
});
const shot = async (n) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/${n}.png`, Buffer.from(data, 'base64'));
};

await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);

// DEV sign-in + create a project, same path the QA harness uses.
const booted = await page.evaluate(async () => {
  const dev = window.__nexoDevSignIn;
  if (!dev) return { ok: false, why: 'no dev sign-in' };
  try {
    await dev();
    return { ok: true };
  } catch (e) {
    return { ok: false, why: String(e).slice(0, 200) };
  }
});
console.log('SIGNIN', JSON.stringify(booted));
await page.waitForTimeout(3000);
await shot('gpu-1-after-signin');

// Create a project through the hub if we are there.
const created = await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => /new project|create|blank/i.test(b.textContent || ''));
  if (btn) { btn.click(); return 'clicked:' + btn.textContent.trim().slice(0, 30); }
  return 'no button';
});
console.log('HUB', created);
await page.waitForTimeout(6000);
await shot('gpu-2-hub');

// Wait for the canvas and the engine.
let engineInfo = null;
for (let i = 0; i < 30; i++) {
  engineInfo = await page.evaluate(() => {
    const e = window.__nexoEngine;
    if (!e) return { engine: false, hasCanvas: !!document.querySelector('canvas') };
    return {
      engine: true,
      backend: e.bootInfo?.backend,
      fps: Number(e.scene?.getEngine().getFps?.()?.toFixed?.(1)),
      frameId: e.scene?.getEngine().frameId,
      meshes: e.scene?.meshes.length,
    };
  });
  if (engineInfo.engine) break;
  await page.waitForTimeout(3000);
}
console.log('ENGINE', JSON.stringify(engineInfo));
await page.waitForTimeout(12000);
const after = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return e ? {
    backend: e.bootInfo?.backend,
    fps: Number(e.scene.getEngine().getFps?.().toFixed?.(1)),
    frameId: e.scene.getEngine().frameId,
    meshes: e.scene.meshes.length,
    perf: window.__nexoStore.getState().perf,
  } : { engine: false };
});
console.log('AFTER12S', JSON.stringify(after));
await shot('gpu-3-viewport');
console.log('LOGS', JSON.stringify(logs.slice(0, 14), null, 1));
await browser.close();
