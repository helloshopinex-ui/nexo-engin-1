import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser, shot } = await setup({ width: 1100, height: 760 });
const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text().slice(0, 300)}`);
});
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message.slice(0, 300)}`));
await signInAndCreateProject(page, click, 5000);
await waitForEngine(page, 300000);
for (let i = 0; i < 4; i++) {
  await page.waitForTimeout(9000);
  const s = await page.evaluate(() => {
    const e = window.__nexoEngine;
    return {
      fps: Number(e.scene.getEngine().getFps().toFixed(1)),
      frame: e.scene.getEngine().getFrameId?.(),
      meshes: e.scene.meshes.map((m) => m.name).slice(0, 20),
      env: e.scene.environmentTexture?.name ?? null,
      skyEnabled: e.environment?.atmosphere?.isEnabled?.(),
      sunI: e.lighting?.sun?.intensity?.toFixed?.(2),
      exposure: e.settings?.environment?.exposure,
    };
  });
  console.log(`T${i}`, JSON.stringify(s));
  await shot(`sh-${i}`);
}
console.log('LOGS', JSON.stringify(logs.slice(0, 25), null, 1));
await browser.close();
