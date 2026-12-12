/**
 * Studio ⇄ Blender — end-to-end through the **real Vite dev server**.
 *
 * The browser smoke (`qa/smokeBlenderPanel.mjs`) covers the panel's DOM. This covers
 * the other half a user depends on and that the browser cannot prove cheaply here:
 * the Studio's own origin → Vite's `/api/bridge` proxy → the bridge → real Blender,
 * plus the signed-asset path a browser's <img>/GLTFLoader takes.
 *
 * It is honest about what it is: HTTP-level, not DOM-level. Every assertion below
 * is a real request against a running server.
 *
 * Usage:  node qa/bridgeThroughStudio.mjs         (Studio on :5173, bridge on :8787)
 */
import { decodePng, imageStats } from './lib/png.mjs';

const STUDIO = process.env.NEXO_STUDIO || 'http://127.0.0.1:5173';
const results = [];

const check = async (name, fn) => {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`PASS  ${name} → ${detail}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`FAIL  ${name} :: ${err.message}`);
  }
};
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const json = async (path, init = {}) => {
  const response = await fetch(`${STUDIO}${path}`, init);
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body, headers: response.headers };
};

let token = null;
const authed = (path, init = {}) =>
  json(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
  });
// approvalId is a *top-level* field, not part of args: the protocol drops unknown
// argument names (that's how "no Python smuggling" is enforced), so nesting it in
// args would silently strip it and every approval would look unused.
const call = (command, args, approvalId) =>
  authed('/api/bridge/call', { method: 'POST', body: JSON.stringify({ command, args, ...(approvalId ? { approvalId } : {}) }) });

console.log(`Studio ${STUDIO}\n`);

try {
  await check('the Studio serves the Blender panel module from its own origin', async () => {
    const response = await fetch(`${STUDIO}/src/blender/BlenderPanel.tsx`);
    expect(response.ok, `HTTP ${response.status}`);
    const source = await response.text();
    expect(source.includes('bridge'), 'module has no bridge wiring');
    expect(!source.includes('setTimeout(() => resolve(true)'), 'module contains a fake connection helper');
    return `${source.length} B compiled by Vite`;
  });

  await check('the Studio proxies /api/bridge to the local bridge', async () => {
    const { status, body } = await json('/api/bridge/status');
    expect(status === 200, `HTTP ${status}`);
    expect(body.bridge?.version, 'no bridge version');
    return `bridge ${body.bridge.version} · blender ${body.blender?.connected ? body.blender.version : 'not connected'}`;
  });

  await check('an unauthenticated command is refused', async () => {
    const { status, body } = await json('/api/bridge/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'scene.inspect', args: {} }),
    });
    expect(status === 401, `expected 401, got ${status}`);
    expect(/token/i.test(body.error ?? ''), `unexpected error: ${body.error}`);
    return `401 · ${body.error}`;
  });

  await check('pairing a code issued by Blender yields a working session', async () => {
    const issued = await json('/api/bridge/pairing', { method: 'POST', body: '{}' });
    expect(issued.status === 200, `code issue failed: ${issued.status}`);
    const claimed = await json('/api/bridge/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: issued.body.code, projectId: 'qa_studio', origin: STUDIO }),
    });
    expect(claimed.status === 200, `pair failed: ${JSON.stringify(claimed.body)}`);
    token = claimed.body.token;
    return `code ${issued.body.code} → session · expires ${new Date(claimed.body.expiresAt).toISOString().slice(11, 16)}Z`;
  });

  await check('scene.inspect reports the real Blender scene', async () => {
    const { status, body } = await call('scene.inspect', { includeMaterials: true, includeMeshes: true });
    expect(status === 200 && body.ok, `inspect failed: ${JSON.stringify(body).slice(0, 160)}`);
    const result = body.result;
    expect(Array.isArray(result.objects) && result.objects.length > 0, 'no objects in the report');
    expect(result.blender, 'no Blender version in the report');
    return `${result.counts.objects} objects · ${result.counts.triangles} tris · ${result.counts.materials} materials · Blender ${result.blender}`;
  });

  await check('a real object is created through the Studio origin', async () => {
    const name = `StudioProbe${Date.now().toString(36).slice(-5)}`;
    const { body } = await call('object.create', { kind: 'cube', name, size: 1.5, position: [1, 2, 3] });
    expect(body.ok, `create failed: ${body.error}`);
    expect(body.result.name === name, 'Blender named it something else');
    expect(body.result.triangles === 12, `cube has ${body.result.triangles} triangles`);
    // And it is really there.
    const inspect = await call('scene.inspect', { includeMaterials: false, includeMeshes: false });
    const found = inspect.body.result.objects.find((o) => o.name === name);
    expect(found, 'the new object is not in the scene');
    expect(found.location[0] === 1 && found.location[2] === 3, `wrong location ${JSON.stringify(found.location)}`);
    return `${name} · 12 tris · at ${JSON.stringify(found.location)}`;
  });

  await check('an export yields a real, downloadable GLB', async () => {
    const fileName = `studio-probe-${Date.now().toString(36)}.glb`;
    const { body } = await call('asset.export', { fileName, applyModifiers: true });
    expect(body.ok, `export failed: ${body.error}`);
    expect(body.asset?.fileName === fileName, 'no asset descriptor returned');
    // The URL handed to the browser must be signed, and must actually serve a GLB.
    const signed = body.asset.url;
    expect(signed.includes('sig='), 'asset URL is unsigned');
    const file = await fetch(`${STUDIO}${signed}`);
    expect(file.status === 200, `asset download HTTP ${file.status}`);
    expect(file.headers.get('content-type')?.includes('gltf-binary'), `type ${file.headers.get('content-type')}`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4)) === 'glTF', 'not a GLB (bad magic)');
    const declared = new DataView(bytes.buffer).getUint32(8, true);
    expect(declared === bytes.length, `GLB length header ${declared} != ${bytes.length}`);
    return `${fileName} · ${bytes.length} B · glTF v${new DataView(bytes.buffer).getUint32(4, true)} · served through Studio origin`;
  });

  await check('the bridge refuses an unsigned asset link', async () => {
    const { status } = await json('/api/bridge/asset/exports/whatever.glb');
    expect(status === 401, `expected 401, got ${status}`);
    return '401 · unsigned asset requests are refused';
  });

  await check('a destructive command needs approval and does nothing without it', async () => {
    const created = await call('object.create', { kind: 'plane', name: 'ApprovalProbe' });
    expect(created.body.ok, `setup create failed: ${created.body.error}`);
    const denied = await call('object.delete', { names: ['ApprovalProbe'] });
    expect(denied.status === 428, `expected 428, got ${denied.status}`);
    expect(denied.body.code === 'E_APPROVAL_REQUIRED', `code ${denied.body.code}`);
    const still = await call('scene.inspect', { includeMaterials: false, includeMeshes: false });
    expect(still.body.result.objects.some((o) => o.name === 'ApprovalProbe'), 'the object vanished without approval');
    const pending = await authed('/api/bridge/approvals');
    const approval = (pending.body.approvals ?? []).find((a) => a.command === 'object.delete');
    expect(approval, 'no approval was registered');
    // Approve, then run the *same* request.
    const decided = await authed('/api/bridge/approvals/decide', {
      method: 'POST',
      body: JSON.stringify({ id: approval.id, approve: true }),
    });
    expect(decided.body.ok, `approval failed: ${decided.body.error}`);
    const deleted = await call('object.delete', { names: ['ApprovalProbe'] }, approval.id);
    expect(deleted.body.ok, `delete after approval failed: ${deleted.body.error}`);
    const gone = await call('scene.inspect', { includeMaterials: false, includeMeshes: false });
    expect(!gone.body.result.objects.some((o) => o.name === 'ApprovalProbe'), 'the object survived an approved delete');
    // Replaying the same approval must not work a second time.
    const replay = await call('object.delete', { names: ['ApprovalProbe'] }, approval.id);
    expect(replay.status === 428, `a used approval was accepted (HTTP ${replay.status})`);
    return '428 without approval · approved delete ran once · replay refused';
  });

  await check('a rendered PNG is served and is a real image', async () => {
    const listing = await authed('/api/bridge/assets?kind=renders&limit=5');
    const png = (listing.body.assets ?? []).find((a) => a.fileName.endsWith('.png'));
    expect(png, 'no rendered PNG in the store — run `npm run bridge:test` first');
    expect(png.url.includes('sig='), 'render URL is unsigned');
    const response = await fetch(`${STUDIO}${png.url}`);
    expect(response.status === 200, `HTTP ${response.status}`);
    const buffer = new Uint8Array(await response.arrayBuffer());
    const stats = imageStats(decodePng(Buffer.from(buffer)));
    expect(stats.width > 0 && stats.height > 0, 'PNG has no dimensions');
    expect(stats.mean > 0.01, `render is black (mean ${stats.mean.toFixed(4)})`);
    return `${png.fileName} · ${stats.width}×${stats.height} · mean ${stats.mean.toFixed(4)} · ${(stats.brightFraction * 100).toFixed(0)}% lit`;
  });

  await check('the audit trail is readable and carries no session token', async () => {
    const { body } = await authed('/api/bridge/history?limit=80');
    const entries = body.entries ?? [];
    expect(entries.length > 0, 'no audit entries');
    const serialized = JSON.stringify(entries);
    expect(!serialized.includes(token), 'the session token appears in the audit log');
    const events = new Set(entries.map((e) => e.event));
    expect(events.has('paired'), 'no pairing event was recorded');
    return `${entries.length} entries · ${[...events].slice(0, 5).join(', ')} · token not present`;
  });
} finally {
  const failed = results.filter((r) => !r.ok);
  console.log(`\nSTUDIO BRIDGE ${results.length - failed.length}/${results.length}`);
  if (failed.length) console.log(failed.map((f) => `  ✗ ${f.name}: ${f.error}`).join('\n'));
  process.exit(failed.length ? 1 : 0);
}
