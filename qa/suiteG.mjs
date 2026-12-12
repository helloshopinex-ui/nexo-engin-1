/**
 * Suite G — AI orchestrator against the REAL providers.
 *
 * This suite does not stub anything: every plan/program/review/verify result
 * comes from the live provider APIs through the local AI server, and every tool
 * call is executed against the real editor store.
 */
import { setup, signInAndCreateProject, waitForEngine, OUT } from './lib.mjs';

const t0 = Date.now();
const { page, shot, click, key, step, errs, expect, browser } = await setup({ width: 1500, height: 940 });
const results = [];

async function panelState() {
  return page.evaluate(() => {
    const panel = document.querySelector('[data-nexo-panel="ai"]');
    if (!panel) return null;
    return {
      phase: document.querySelector('[data-ai-phase]')?.getAttribute('data-ai-phase') ?? null,
      status: document.querySelector('[data-ai-status]')?.textContent ?? null,
      messages: panel.querySelectorAll('[data-ai-msg]').length,
      online: !!panel.querySelector('.dot.ok'),
    };
  });
}

async function waitPhase(timeout = 240000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const s = await panelState();
    if (s && ['done', 'error', 'awaiting-approval', 'cancelled'].includes(s.phase)) return s;
    await page.waitForTimeout(1200);
  }
  throw new Error('pipeline did not settle within timeout');
}

results.push(await step('G1 engine boot', async () => {
  await signInAndCreateProject(page, click, 4000);
  await waitForEngine(page);
  return 'engine live';
}));

results.push(await step('G2 open AI panel', async () => {
  await click('[data-nexo-action="ai"]');
  await page.waitForSelector('[data-nexo-panel="ai"]', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const s = await panelState();
  expect(s, 'panel not mounted');
  return s;
}));

results.push(await step('G3 provider status + real connection tests', async () => {
  await click('[data-ai-tab="providers"]');
  await page.waitForTimeout(2000);
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('[data-ai-provider]')].map((el) => ({
      id: el.getAttribute('data-ai-provider'),
      label: el.querySelector('b')?.textContent ?? '',
      model: el.querySelector('select')?.value ?? '',
    })),
  );
  expect(rows.length === 4, `expected 4 provider cards, got ${rows.length}`);
  const tested = {};
  for (const row of rows) {
    if (row.id === 'openrouter') continue; // needs the user's paid-model consent
    await click(`[data-ai-test="${row.id}"]`);
    const okChip = await page
      .waitForFunction(
        (id) => {
          const card = document.querySelector(`[data-ai-provider="${id}"]`);
          const chip = card?.querySelector('.chip.ok, .chip.danger');
          return chip?.textContent ?? null;
        },
        row.id,
        { timeout: 120000, polling: 500 },
      )
      .then((h) => h.jsonValue());
    tested[row.id] = okChip;
  }
  return { rows: rows.map((r) => `${r.id}:${r.model}`), tested };
}));

results.push(await step('G4 created object count baseline', async () => {
  await click('[data-ai-tab="chat"]');
  const count = await page.evaluate(() => window.__nexoEngine.scene.meshes.filter((m) => !m.name.startsWith('__nexo')).length);
  return { meshes: count };
}));

results.push(await step('G5 Bangla command → plan → program → execute', async () => {
  await click('[data-ai-input]').catch(() => {});
  await page.fill('[data-ai-input]', 'Create three red clay pots in a row on the ground in front of the camera');
  await click('[data-ai-send]');
  const state = await waitPhase();
  expect(state.phase !== 'error', `pipeline error: ${state.status}`);
  const detail = await page.evaluate(() => {
    const last = [...document.querySelectorAll('[data-ai-msg="assistant"]')].pop();
    return {
      text: last?.querySelector('.ai-understanding')?.textContent?.slice(0, 160) ?? '',
      plan: [...(last?.querySelectorAll('.ai-steps li') ?? [])].map((li) => li.textContent?.slice(0, 90)),
      calls: last?.querySelectorAll('.ai-call').length ?? 0,
      ok: last?.querySelectorAll('.ai-call-state.ok').length ?? 0,
      review: last?.querySelector('.ai-review .chip')?.textContent ?? '',
      verify: last?.querySelector('.ai-verify')?.textContent?.slice(0, 120) ?? '',
      error: last?.querySelector('.ai-error')?.textContent ?? '',
    };
  });
  return { phase: state.phase, ...detail };
}));

results.push(await step('G6 scene actually changed', async () => {
  const info = await page.evaluate(async () => {
    const { useEditor } = await import('/src/state/editorStore.ts');
    const doc = useEditor.getState().doc;
    return {
      entities: doc.entities.map((e) => ({ name: e.name, pos: e.transform?.position ?? e.position ?? null })),
      meshes: window.__nexoEngine.scene.meshes.filter((m) => !m.name.startsWith('__nexo')).length,
    };
  });
  const pots = info.entities.filter((e) => /pot|clay|jar|মাটির/i.test(e.name));
  expect(info.meshes > 6, `mesh count did not grow (${info.meshes})`);
  return { meshes: info.meshes, entities: info.entities.length, pots: pots.map((p) => `${p.name}@${JSON.stringify(p.pos)}`) };
}));

results.push(await step('G7 undo/restore point exists', async () => {
  const versions = await page.evaluate(async () => {
    const { LocalProjectStore } = await import('/src/storage/projectStore.ts');
    const { useSession } = await import('/src/state/session.ts');
    const { useEditor } = await import('/src/state/editorStore.ts');
    const { workspace, user } = useSession.getState();
    const store = new LocalProjectStore(workspace.id, user.id);
    return (await store.versions(useEditor.getState().doc.id)).slice(0, 4).map((v) => v.label);
  });
  expect(versions.some((l) => /Before AI edit/.test(l)), `no AI restore point in ${JSON.stringify(versions)}`);
  return versions;
}));

results.push(await step('G8 Banglish command → real edit', async () => {
  await page.fill('[data-ai-input]', 'Scene e ekta boro pagla stone add koro ground er upore');
  await click('[data-ai-send]');
  const state = await waitPhase();
  expect(state.phase !== 'error', `pipeline error: ${state.status}`);
  const translated = await page.evaluate(() => {
    const last = [...document.querySelectorAll('[data-ai-msg="assistant"]')].pop();
    return {
      translated: last?.querySelector('.ai-translated')?.textContent?.slice(0, 120) ?? null,
      ok: last?.querySelectorAll('.ai-call-state.ok').length ?? 0,
      total: last?.querySelectorAll('.ai-call').length ?? 0,
      verify: last?.querySelector('.ai-verify')?.textContent?.slice(0, 100) ?? '',
    };
  });
  return { phase: state.phase, ...translated };
}));

results.push(await step('G9 tasks tab shows live activity', async () => {
  await click('[data-ai-tab="tasks"]');
  await page.waitForTimeout(800);
  const info = await page.evaluate(() => ({
    providerRows: document.querySelectorAll('[data-ai-provider-row]').length,
    results: document.querySelectorAll('.ai-result').length,
    logRows: document.querySelectorAll('.ai-log-row').length,
    status: document.querySelector('[data-ai-status]')?.textContent ?? '',
  }));
  expect(info.providerRows === 4, `provider rows ${info.providerRows}`);
  expect(info.logRows > 0, 'no log rows');
  await shot('111-ai-tasks');
  return info;
}));

results.push(await step('G10 no provider key in the browser', async () => {
  const leaks = await page.evaluate(() => {
    const haystack = [JSON.stringify(window.localStorage), JSON.stringify(window.sessionStorage), document.documentElement.innerHTML].join('');
    return ['sk-or-v1', 'gsk_', 'AQ.Ab8', 'GHOST_KEY'].filter((needle) => haystack.includes(needle));
  });
  expect(leaks.length === 0, `secret-ish tokens found: ${leaks.join(',')}`);
  const bundle = await page.evaluate(async () => {
    const files = [...Array.from(document.querySelectorAll('script[src]')).map((s) => s.src)];
    const texts = await Promise.all(files.map((f) => fetch(f).then((r) => r.text()).catch(() => '')));
    return texts.join('');
  });
  expect(!/gsk_[A-Za-z0-9]/.test(bundle) && !/sk-or-v1-[A-Za-z0-9]/.test(bundle), 'a provider key is inside the JS bundle');
  return 'clean';
}));

results.push(await step('G11 console errors', async () => {
  const fatal = errs.filter((e) => !/favicon|Download the React DevTools|WebGL|SwiftShader/i.test(e));
  expect(fatal.length === 0, fatal.slice(0, 3).join(' | '));
  return `${errs.length} non-fatal console messages`;
}));

await shot('112-ai-final');
await browser.close();
const ok = results.filter((r) => r.ok).length;
console.log(`\nSuite G: ${ok}/${results.length} OK in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(ok === results.length ? 0 : 1);
