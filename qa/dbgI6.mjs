import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { page, click, browser, errs } = await setup({ width: 960, height: 640 });
page.on('console', (m) => {
  const t = m.text();
  if (/nexo\]|glTF|GLTF|Failed|failed/i.test(t)) console.log('[console]', m.type(), t.slice(0, 300));
});
page.on('crash', () => console.log('!!! PAGE CRASHED'));
await signInAndCreateProject(page, click, 3000);
await waitForEngine(page, 120000);
console.log('engine up, meshes:', await page.evaluate(() => window.__nexoEngine.scene.meshes.length));

const count = () => page.evaluate(() => window.__nexoEngine.scene.meshes.length);
const before = await count();

// Add the model entity through the real tool layer.
const built = await page.evaluate(async () => {
  const { runProgram } = await import('/src/ai/runner.ts');
  const { createToolContext } = await import('/src/ai/context.ts');
  const run = await runProgram(
    [{ id: 'b1', tool: 'blender.build', args: { template: 'bollard', name: 'Probe Bollard', position: [0, 0, 4] } }],
    createToolContext(),
    { approved: new Set() },
  );
  return { ok: run.results[0].ok, error: run.results[0].error, result: run.results[0].result };
});
console.log('tool:', JSON.stringify(built).slice(0, 300));

for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(2000);
  const c = await count().catch(() => -1);
  const tagged = await page.evaluate(() => window.__nexoEngine.scene.meshes.filter((m) => m.metadata?.nexoEntityId).length).catch(() => -1);
  console.log(`  +${(i + 1) * 2}s meshes=${c} tagged=${tagged}`);
  if (c > before) break;
}
console.log('errors:', errs.slice(0, 4));
await browser.close();
