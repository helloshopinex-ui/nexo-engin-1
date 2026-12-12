/**
 * Suite H — AI safety rails (no provider calls: deterministic and fast).
 *
 * Proves the parts that must never depend on a model behaving well:
 *   - destructive steps are held for explicit approval,
 *   - discarding an approval changes nothing,
 *   - approving executes and leaves a restore point,
 *   - the runner refuses (skips) destructive calls that were not approved,
 *   - "$stepId" references resolve and unresolved ones fail loudly.
 */
import { setup, signInAndCreateProject, waitForEngine, OUT } from './lib.mjs';

const t0 = Date.now();
const { page, shot, click, step, expect, errs, browser } = await setup({ width: 1500, height: 940 });
const results = [];

const targets = () =>
  page.evaluate(async () => {
    const { useEditor } = await import('/src/state/editorStore.ts');
    const doc = useEditor.getState().doc;
    const parents = new Set(doc.entities.map((e) => e.parentId).filter(Boolean));
    const victim =
      doc.entities.find((e) => !parents.has(e.id) && !/^(world|ground|camera|light|sun)/i.test(e.name)) ??
      doc.entities.find((e) => !parents.has(e.id)) ??
      doc.entities[doc.entities.length - 1];
    return { count: doc.entities.length, victim: { id: victim.id, name: victim.name } };
  });

results.push(await step('H1 engine boot', async () => {
  await signInAndCreateProject(page, click, 4000);
  await waitForEngine(page);
  await click('[data-nexo-action="ai"]');
  await page.waitForSelector('[data-nexo-panel="ai"]', { timeout: 15000 });
  return await targets();
}));

results.push(await step('H2 destructive program is held for approval', async () => {
  const { victim, count } = await targets();
  await page.evaluate((victim) => {
    const useAI = window.__nexoAI;
    if (!useAI) throw new Error('DEV AI store handle missing');
    const program = {
      calls: [{ id: 'd1', tool: 'scene.delete', args: { ids: [victim.id] }, why: 'cleanup' }],
      summary: 'Delete one object',
      provider: 'test',
      model: 'test',
    };
    useAI.setState({
      open: true,
      pending: { calls: program.calls, program, message: 'delete that object' },
      phase: 'awaiting-approval',
      statusText: 'Waiting for your approval to run destructive steps',
    });
  }, victim);
  await page.waitForSelector('[data-ai-approval]', { timeout: 10000 });
  const text = await page.evaluate(() => ({
    head: document.querySelector('.ai-approval-head')?.textContent ?? '',
    items: [...document.querySelectorAll('.ai-approval li')].map((li) => li.textContent ?? ''),
  }));
  expect(/destructive/i.test(text.head), 'approval card missing warning');
  expect(text.items.some((i) => /scene\.delete/.test(i)), `delete not listed: ${JSON.stringify(text.items)}`);
  await shot('113-ai-approval');
  return { head: text.head, items: text.items, entitiesBefore: count };
}));

results.push(await step('H3 discard changes nothing', async () => {
  const before = await targets();
  await click('[data-ai-discard]');
  await page.waitForTimeout(500);
  const after = await targets();
  expect(after.count === before.count, `entity count changed ${before.count} → ${after.count}`);
  const card = await page.evaluate(() => !!document.querySelector('[data-ai-approval]'));
  expect(!card, 'approval card still visible after discard');
  return `${after.count} objects intact`;
}));

results.push(await step('H4 approve executes the delete + saves a restore point', async () => {
  const { victim } = await targets();
  await page.evaluate((victim) => {
    const useAI = window.__nexoAI;
    const program = {
      calls: [{ id: 'd2', tool: 'scene.delete', args: { ids: [victim.id] }, why: 'cleanup' }],
      summary: 'Delete one object',
      provider: 'test',
      model: 'test',
    };
    useAI.setState({
      messages: [
        ...useAI.getState().messages,
        { id: 'h4', role: 'assistant', text: 'delete request', at: Date.now(), program },
      ],
      pending: { calls: program.calls, program, message: 'delete that object' },
      phase: 'awaiting-approval',
    });
  }, victim);
  await page.waitForSelector('[data-ai-approve]', { timeout: 10000 });
  await click('[data-ai-approve]');
  const done = await page
    .waitForFunction(() => {
      const phase = window.__nexoAI?.getState().phase;
      return phase && ['done', 'error'].includes(phase) ? phase : false;
    }, undefined, { timeout: 60000, polling: 500 })
    .then((h) => h.jsonValue());
  expect(done === 'done', `approval run ended in ${done}`);
  const state = await page.evaluate(async (victim) => {
    const useAI = window.__nexoAI;
    const { useEditor } = await import('/src/state/editorStore.ts');
    const { LocalProjectStore } = await import('/src/storage/projectStore.ts');
    const { useSession } = await import('/src/state/session.ts');
    const doc = useEditor.getState().doc;
    const store = new LocalProjectStore(useSession.getState().workspace.id, useSession.getState().user.id);
    const versions = await store.versions(doc.id);
    return {
      gone: !doc.entities.some((e) => e.id === victim.id),
      count: doc.entities.length,
      restorePoints: versions.filter((v) => /Before AI edit/.test(v.label)).length,
      run: useAI.getState().lastRun?.results?.map((r) => `${r.tool}:${r.ok}`) ?? [],
    };
  }, victim);
  expect(state.gone, 'approved delete did not remove the object');
  expect(state.restorePoints > 0, 'no restore point was saved before the destructive run');
  return state;
}));

results.push(await step('H5 unapproved destructive call is skipped by the runner', async () => {
  const out = await page.evaluate(async () => {
    const { useEditor } = await import('/src/state/editorStore.ts');
    const { runProgram } = await import('/src/ai/runner.ts');
    const { createToolContext } = await import('/src/ai/context.ts');
    const doc = useEditor.getState().doc;
    const victim = doc.entities[doc.entities.length - 1];
    const run = await runProgram(
      [{ id: 'x1', tool: 'scene.delete', args: { ids: [victim.id] } }],
      createToolContext(),
      { approved: new Set() },
    );
    return {
      skipped: run.results[0]?.skipped === true,
      needsApproval: run.results[0]?.needsApproval === true,
      stillThere: useEditor.getState().doc.entities.some((e) => e.id === victim.id),
    };
  });
  expect(out.skipped && out.needsApproval, 'runner did not gate the destructive call');
  expect(out.stillThere, 'object was deleted without approval');
  return out;
}));

results.push(await step('H6 reference resolution: good ref works, bad ref fails loudly', async () => {
  const out = await page.evaluate(async () => {
    const { resolveRefs } = await import('/src/ai/runner.ts');
    const ids = new Map([['a1', 'ent_123']]);
    const ok = resolveRefs({ id: '$a1', nested: { ids: ['$a1'] } }, ids);
    let bad = null;
    try {
      resolveRefs({ id: '$nope' }, ids);
    } catch (e) {
      bad = e.message;
    }
    return { ok, bad };
  });
  expect(out.ok.id === 'ent_123' && out.ok.nested.ids[0] === 'ent_123', 'valid reference not resolved');
  expect(/Unresolved reference/.test(out.bad ?? ''), 'bad reference did not throw');
  return out;
}));

results.push(await step('H7 stop button cancels a running task', async () => {
  await page.evaluate(() => {
    window.__nexoAI.setState({ busy: true, phase: 'planning', open: true });
  });
  await page.waitForTimeout(300);
  await click('[data-ai-cancel]');
  const phase = await page.evaluate(() => {
    const useAI = window.__nexoAI;
    return { phase: useAI.getState().phase, busy: useAI.getState().busy };
  });
  expect(phase.phase === 'cancelled' && phase.busy === false, `cancel left ${JSON.stringify(phase)}`);
  return phase;
}));

results.push(await step('H8 no secrets in the page, no console errors', async () => {
  const leaks = await page.evaluate(() =>
    ['sk-or-v1', 'gsk_', 'AQ.Ab8'].filter((n) =>
      [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.documentElement.innerHTML].join('').includes(n),
    ),
  );
  expect(leaks.length === 0, `secrets in page: ${leaks}`);
  // Suite H injects artificial states (test programs, fake tasks); React key
  // warnings from those fixtures are not application errors.
  const fatal = errs.filter((e) => !/favicon|React DevTools|WebGL|SwiftShader|same key/i.test(e));
  expect(fatal.length === 0, fatal.slice(0, 2).join(' | '));
  return 'clean';
}));

await browser.close();
const ok = results.filter((r) => r.ok).length;
console.log(`\nSuite H: ${ok}/${results.length} OK in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(ok === results.length ? 0 : 1);
