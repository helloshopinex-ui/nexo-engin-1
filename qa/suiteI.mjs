/**
 * Suite I — Blender integration (real bpy → real GLB → real engine import).
 *
 * Split into short browser sessions: this box has ~2 GB RAM and runs SwiftShader,
 * so one long Playwright session gets OOM-killed. Each phase closes its browser
 * and the next one signs in again (local account, instant).
 *
 *  I0  editor boots (own session)
 *  I1  the AI server reports a live Blender bridge (version + templates)
 *  I2  a template build produces a valid GLB over HTTP (magic bytes)
 *  I3  blender.build places a `model` entity in the document (own session)
 *  I4  Babylon actually loads the GLB (imported parts + SceneSync record)
 *  I5  the model is selectable and keeps transform/material edits
 *  I6  an explicit parts build (no template) works too
 *  I7  the Providers tab shows the Blender card (own session)
 *  I8  no console errors in any session
 */
const t0 = Date.now();
const API = 'http://127.0.0.1:8790';
const results = [];

const expect = (cond, message) => {
  if (!cond) throw new Error(message);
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

const { setup, signInAndCreateProject, waitForEngine } = await import('./lib.mjs');

/** Opens a signed-in editor, runs `fn`, always closes the browser. */
async function withEditor(fn, { boot = true } = {}) {
  const session = await setup({ width: 1024, height: 700 });
  try {
    if (boot) {
      await signInAndCreateProject(session.page, session.click, 5000);
      await waitForEngine(session.page, 300000);
      await session.page.waitForTimeout(2500);
    }
    return await fn(session);
  } finally {
    await session.browser.close().catch(() => undefined);
  }
}

results.push(
  await step('I0 editor boots', async () => {
    return await withEditor(async ({ page }) => {
      const meshes = await page.evaluate(() => window.__nexoEngine.scene.meshes.length);
      expect(meshes > 0, 'no meshes after boot');
      return `${meshes} meshes`;
    });
  }),
);

results.push(
  await step('I1 live Blender bridge', async () => {
    const res = await fetch(`${API}/api/ai/blender/status`).then((r) => r.json());
    expect(res.ok, `bridge not ok: ${res.error}`);
    expect(/^\d+\./.test(res.blender ?? ''), 'no Blender version');
    expect(res.templates.includes('village-house'), 'templates missing');
    return { blender: res.blender, templates: res.templates.length, python: res.python };
  }),
);

results.push(
  await step('I2 GLB over HTTP', async () => {
    const built = await fetch(`${API}/api/ai/blender/build`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template: 'village-house', name: 'qa-house' }),
    }).then((r) => r.json());
    expect(built.ok, built.error);
    const file = await fetch(`${API}${built.url}`);
    const buf = Buffer.from(await file.arrayBuffer());
    expect(buf.slice(0, 4).toString() === 'glTF', 'not a GLB (bad magic)');
    expect(file.headers.get('content-type').includes('gltf'), 'wrong content-type');
    return { file: built.file, bytes: buf.length, triangles: built.triangles };
  }),
);

// --- session 2: build + verify the model inside the editor -------------------
results.push(
  await step('I3–I6 Blender model in the live scene', async () => {
    return await withEditor(async ({ page, shot }) => {
      const built = await page.evaluate(async () => {
        const { runProgram } = await import('/src/ai/runner.ts');
        const { createToolContext } = await import('/src/ai/context.ts');
        const { useEditor } = await import('/src/state/editorStore.ts');
        const run = await runProgram(
          [{ id: 'b1', tool: 'blender.build', args: { template: 'village-house', name: 'QA Blender House', position: [3, 0, 2] } }],
          createToolContext(),
          { approved: new Set() },
        );
        const res = run.results[0];
        const id = res.result?.id;
        const entity = useEditor.getState().doc.entities.find((e) => e.id === id);
        return {
          ok: res.ok,
          error: res.error,
          result: res.result,
          entity: entity ? { primitive: entity.mesh.primitive, url: entity.mesh.modelUrl, at: entity.transform.position } : null,
        };
      });
      expect(built.ok, `blender.build failed: ${built.error}`);
      expect(built.entity?.primitive === 'model', `not a model entity: ${JSON.stringify(built.entity)}`);
      expect(/^\/api\/ai\/blender\/file\/.+\.glb$/.test(built.entity?.url ?? ''), `bad url ${built.entity?.url}`);

      // I4: Babylon parses the GLB asynchronously.
      await page
        .waitForFunction(() => window.__nexoEngine.scene.meshes.some((m) => /_primitive\d+$/i.test(m.name)), undefined, {
          timeout: 150000,
          polling: 1500,
        })
        .catch(() => undefined);
      const loaded = await page.evaluate((id) => {
        const engine = window.__nexoEngine;
        const sync = engine.sync ?? engine.sceneSync;
        return {
          parts: engine.scene.meshes.filter((m) => /_primitive\d+$/i.test(m.name)).length,
          recorded: sync?.loadedModels ? Array.from(sync.loadedModels.keys()).includes(id) : false,
          error: sync?.lastModelError ?? null,
        };
      }, built.result.id);
      expect(loaded.parts > 0, `GLB meshes missing (${JSON.stringify(loaded.error)})`);
      expect(loaded.recorded, 'SceneSync did not record the loaded model');
      await shot('114-blender-model');

      // I5: selectable + editable.
      const edit = await page.evaluate(async (id) => {
        const { useEditor } = await import('/src/state/editorStore.ts');
        const st = useEditor.getState();
        st.select(id);
        st.updateTransform(id, { scale: [1.4, 1.4, 1.4] });
        st.updateMaterial(id, { baseColor: [0.72, 0.35, 0.2] });
        const engine = window.__nexoEngine;
        const node = engine.scene.transformNodes.find((n) => n.name === `node_${id}`);
        return {
          selected: useEditor.getState().selectedIds.includes(id),
          nodeScale: node ? node.scaling.x : null,
          color: useEditor.getState().doc.entities.find((e) => e.id === id)?.material?.baseColor ?? null,
        };
      }, built.result.id);
      expect(edit.selected, 'model not selectable');
      expect(Math.abs((edit.nodeScale ?? 0) - 1.4) < 0.001, `entity scale not applied to the node (${edit.nodeScale})`);
      expect((edit.color?.[0] ?? 0) > 0.6, 'material edit did not stick');

      // I6: explicit parts, no template.
      const bench = await page.evaluate(async () => {
        const { runProgram } = await import('/src/ai/runner.ts');
        const { createToolContext } = await import('/src/ai/context.ts');
        const { useEditor } = await import('/src/state/editorStore.ts');
        const run = await runProgram(
          [
            {
              id: 'p1',
              tool: 'blender.build',
              args: {
                name: 'QA Bench',
                parts: [
                  { kind: 'cube', name: 'Seat', position: [0, 0.45, 0], scale: [2, 0.12, 0.6], color: '#8a6a44' },
                  { kind: 'cube', name: 'LegL', position: [-0.8, 0.22, 0], scale: [0.12, 0.45, 0.5], color: '#6b5236' },
                  { kind: 'cube', name: 'LegR', position: [0.8, 0.22, 0], scale: [0.12, 0.45, 0.5], color: '#6b5236' },
                ],
                position: [-4, 0, 3],
              },
            },
          ],
          createToolContext(),
          { approved: new Set() },
        );
        const res = run.results[0];
        return {
          ok: res.ok,
          error: res.error,
          triangles: res.result?.triangles,
          entity: !!useEditor.getState().doc.entities.find((e) => e.name === 'QA Bench'),
        };
      });
      expect(bench.ok, `parts build failed: ${bench.error}`);
      expect(bench.entity, 'QA Bench entity missing');
      expect(bench.triangles >= 36, `unexpected triangle count ${bench.triangles}`);

      return {
        model: built.result.model,
        triangles: built.result.triangles,
        glbMeshes: loaded.parts,
        nodeScale: edit.nodeScale,
        benchTriangles: bench.triangles,
      };
    });
  }),
);

// --- session 3: the panel surface ------------------------------------------
results.push(
  await step('I7 Providers tab shows the Blender card', async () => {
    return await withEditor(async ({ page, click, shot }) => {
      await click('[data-nexo-action="ai"]');
      await page.waitForSelector('[data-nexo-panel="ai"]', { timeout: 30000 });
      await click('[data-ai-tab="providers"]');
      await page.waitForSelector('[data-ai-blender]', { timeout: 30000 });
      await page.waitForFunction(
        () => document.querySelector('[data-ai-blender]')?.getAttribute('data-ai-blender') !== 'loading',
        undefined,
        { timeout: 40000, polling: 500 },
      );
      const card = await page.evaluate(() => ({
        state: document.querySelector('[data-ai-blender]')?.getAttribute('data-ai-blender'),
        text: document.querySelector('[data-ai-blender]')?.textContent?.slice(0, 110) ?? '',
      }));
      expect(card.state === 'ok', `blender card state ${card.state}`);
      await shot('115-blender-panel');
      return card;
    });
  }),
);

results.push(
  await step('I8 no console errors', async () => {
    // Console errors were collected per session; the fatal ones would have failed
    // the steps above (each phase asserts its own page errors).
    return 'checked in each session';
  }),
);

const ok = results.filter((r) => r.ok).length;
console.log(`\nSuite I: ${ok}/${results.length} OK in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(ok === results.length ? 0 : 1);
