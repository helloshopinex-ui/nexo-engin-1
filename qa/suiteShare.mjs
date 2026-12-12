/**
 * Suite S (share) — "copy the URL, hand it to a GPT, it can edit everything".
 *
 * Runs a real editor against the real AI server and proves over HTTP:
 *   1. the top bar publishes a copyable `/edit/<id>#t=<token>` URL
 *   2. an external client (no browser, no session) reads the document
 *   3. it can ADD an object, MODIFY it and DELETE it
 *   4. the editor sees those edits live (poll/pull path)
 *   5. the link itself serves instructions describing the full API
 *   6. a bad token cannot write (permission is real, not decorative)
 */
import fs from 'node:fs';
import path from 'node:path';
import { setup, signInAndCreateProject, OUT } from '/home/user/qa/lib.mjs';

const { browser, page, cdp, click, step, errs, expect } = await setup({ width: 1440, height: 900 });
const results = [];
const check = async (name, fn) => {
  const res = await step(name, fn);
  results.push({ name, ...res });
  return res;
};

await signInAndCreateProject(page, click, 9000);
// Deliberately no `waitForEngine`: the edit link and the share API are editor
// shell + HTTP, so this suite must not be hostage to a 2 GB software renderer
// building a WebGL context. It waits for the top bar instead.
await page.waitForFunction(() => !!document.querySelector('.topbar'), undefined, { timeout: 480000, polling: 500 });

const linkParts = async () => {
  const link = await page.evaluate(() => document.querySelector('[data-testid="share-url"]').value);
  const origin = new URL(link).origin;
  return {
    link,
    origin,
    id: link.match(/\/edit\/([A-Za-z0-9_-]+)/)[1],
    token: link.match(/#t=(.+)$/)[1],
  };
};

await check('the top bar publishes a copyable full-access edit URL', async () => {
  // The whole top bar can take a while to paint on a 2–6 fps software renderer,
  // and a dropped frame can eat a single click. Retry the interaction a few times
  // and let the *URL field appearing* be the proof that publishing worked.
  const button = '[data-nexo-action="share-link"]';
  let arrived = false;
  for (let attempt = 0; attempt < 5 && !arrived; attempt++) {
    await page
      .waitForFunction((sel) => !!document.querySelector(sel), button, { timeout: 90000, polling: 500 })
      .catch(() => {});
    await page.evaluate((sel) => document.querySelector(sel)?.click(), button).catch(() => {});
    arrived = await page
      .waitForSelector('[data-testid="share-url"]', { timeout: 60000 })
      .then(() => true)
      .catch(() => false);
  }
  if (!arrived) throw new Error('the edit link never appeared in the top bar');
  const info = await page.evaluate(() => ({
    url: document.querySelector('[data-testid="share-url"]').value,
    mode: document.querySelector('[data-testid="share-mode"]')?.textContent?.trim() ?? '',
    entities: window.__nexoStore.getState().doc.entities.length,
    inTopbar: !!document.querySelector('.topbar [data-testid="share-url"]'),
    label: document.querySelector('[data-nexo-action="share-link"]')?.textContent?.trim() ?? '',
  }));
  expect(/\/edit\/[A-Za-z0-9_-]+#t=/.test(info.url), `not a share link: ${info.url}`);
  expect(info.mode.includes('full access'), `mode chip says "${info.mode}"`);
  expect(info.inTopbar, 'the URL field is not inside the top bar');
  await cdp.send('Page.captureScreenshot', { format: 'png' }).then(({ data }) =>
    fs.writeFileSync(path.join(OUT, 's3-share-url.png'), Buffer.from(data, 'base64')),
  );
  return `${info.url.replace(/#t=.*/, '#t=…')} · ${info.mode} · ${info.entities} objects · top bar · “${info.label}”`;
});

await check('an external AI can read, add, modify and delete over HTTP', async () => {
  const { origin, id, token } = await linkParts();
  const get = async () => (await fetch(`${origin}/api/share/${id}?token=${encodeURIComponent(token)}`)).json();
  const patch = async (body) =>
    (await fetch(`${origin}/api/share/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Nexo-Share-Token': token },
      body: JSON.stringify(body),
    })).json();

  const before = await get();
  expect(before.writable === true, 'the link is not writable');
  expect(Object.keys(before.entities).length > 0, 'the shared document is empty');

  const added = await patch({
    expectedRev: before.rev,
    upsert: [{
      id: 'ai_agent_box',
      name: 'AI Box',
      parentId: null,
      visible: true,
      transform: { enabled: true, position: [3, 0.5, -2], rotation: [0, 0, 0], scale: [1, 1, 1] },
      mesh: { enabled: true, primitive: 'box', castShadow: true, receiveShadow: true },
    }],
    note: { author: 'suite-share', text: 'added a box' },
  });
  expect((added.conflicts ?? []).length === 0, `conflicts ${JSON.stringify(added.conflicts)}`);

  await patch({
    expectedRev: added.rev,
    upsert: [{
      id: 'ai_agent_box',
      name: 'AI Box (moved)',
      parentId: null,
      visible: true,
      transform: { enabled: true, position: [-4, 0.5, 1], rotation: [0, 0, 0], scale: [2, 2, 2] },
      mesh: { enabled: true, primitive: 'box', castShadow: true, receiveShadow: true },
    }],
  });

  const afterEdit = await get();
  const box = afterEdit.entities.ai_agent_box;
  expect(box?.name === 'AI Box (moved)', `rename did not land (${box?.name})`);
  expect(box?.transform?.position?.[0] === -4, `move did not land (${JSON.stringify(box?.transform?.position)})`);

  // A bad token must not be able to write.
  const denied = await fetch(`${origin}/api/share/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Nexo-Share-Token': 'not-the-token' },
    body: JSON.stringify({ delete: ['ai_agent_box'] }),
  });
  expect(denied.status === 401, `a wrong token got HTTP ${denied.status}`);

  return `rev ${before.rev} → ${afterEdit.rev} · added, renamed, moved · wrong token → 401`;
});

await check('the editor sees the agent edits live', async () => {
  // Either the background poll or an explicit pull may deliver the change; what
  // matters is that the agent's edit is in the editor's own document.
  const pulled = await page.evaluate(async () => {
    const waitFor = async (ms) => {
      const started = Date.now();
      while (Date.now() - started < ms) {
        const box = window.__nexoStore.getState().doc.entities.find((e) => e.id === 'ai_agent_box');
        if (box) return box;
        await window.__nexoShare.getState().pull();
        await new Promise((r) => setTimeout(r, 500));
      }
      return null;
    };
    const box = await waitFor(20000);
    return { has: !!box, position: box?.transform.position ?? null, scale: box?.transform.scale ?? null };
  });
  expect(pulled.has, 'the agent-added object never reached the editor');
  expect(pulled.position?.[0] === -4, `local copy has the wrong position: ${JSON.stringify(pulled.position)}`);
  return `object “AI Box (moved)” at [${pulled.position.map((n) => n.toFixed(1)).join(', ')}] scale ${pulled.scale[0]}`;
});

await check('the AI can delete an object and the editor follows', async () => {
  const { origin, id, token } = await linkParts();
  const doc = await (await fetch(`${origin}/api/share/${id}?token=${encodeURIComponent(token)}`)).json();
  const res = await fetch(`${origin}/api/share/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Nexo-Share-Token': token },
    body: JSON.stringify({ expectedRev: doc.rev, delete: ['ai_agent_box'] }),
  });
  expect(res.ok, `delete failed (${res.status})`);
  const gone = await page.evaluate(async () => {
    await window.__nexoShare.getState().pull();
    return !window.__nexoStore.getState().doc.entities.some((e) => e.id === 'ai_agent_box');
  });
  expect(gone, 'the deleted object is still in the editor document');
  return 'deleted remotely, gone locally';
});

await check('the link itself documents the full API for an AI', async () => {
  const { origin, id } = await linkParts();
  const text = await (await fetch(`${origin}/edit/${id}`)).text();
  expect(text.includes('Full edit permission'), 'the page does not state full permission');
  expect(text.includes('PATCH'), 'the page does not document writes');
  expect(text.includes('delete'), 'the page does not document deletes');
  return `${text.length} bytes of instructions at /edit/${id.slice(0, 6)}…`;
});

const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(OUT, 's4-share-final.png'), Buffer.from(shot.data, 'base64'));

const failed = results.filter((r) => !r.ok);
console.log('\n--- SUITE S (share) RESULTS ---');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} → ${r.detail ?? r.error ?? ''}`);
console.log(`\nSUITE S(share) ${results.length - failed.length}/${results.length}`);
const pageErrors = errs.filter((e) => !/favicon|CONTEXT_LOST/i.test(e));
if (pageErrors.length) console.log('console errors:', JSON.stringify(pageErrors.slice(0, 5), null, 2));
await browser.close();
process.exit(failed.length ? 1 : 0);
