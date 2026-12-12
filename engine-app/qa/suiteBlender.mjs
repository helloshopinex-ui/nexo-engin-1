/**
 * Suite BL — the NEXO ⇄ Blender integration, end to end, for real.
 *
 * Nothing here is mocked. The suite:
 *
 *   1. starts the actual bridge (`server/lib/bridgeCli.mjs` logic, in-process)
 *   2. starts *real Blender* (the bpy 5.3 Python module) running the actual add-on
 *      in `--serve` mode, which connects over a real WebSocket
 *   3. pairs through the real auth flow (code → token)
 *   4. drives the real command surface: create → material → UV → rig → animate →
 *      optimise → export GLB → render → import back
 *   5. verifies the artefacts on disk (GLB magic bytes, parsed glTF JSON, PNG
 *      dimensions, triangle counts) rather than trusting the return value
 *   6. asserts the security properties: no token → 401, unknown command → 400,
 *      destructive without approval → 428, approval bound to args, path escape
 *      refused, and no claim of success when Blender is absent
 *
 * Run: npm run bridge:test   (needs PYTHON_BLENDER with bpy installed)
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';
import { BlenderBridge } from '../server/lib/blenderBridge.mjs';

const PORT = Number(process.env.NEXO_TEST_PORT || 8791);
const DATA = process.env.NEXO_TEST_DATA || '/tmp/nexo-bridge-test';
const BASE = `http://127.0.0.1:${PORT}`;
const ADDON = new URL('../blender/nexo_blender_addon.py', import.meta.url).pathname;
const PYTHON = process.env.PYTHON_BLENDER || '/home/user/.local/bpy/venv/bin/python';

const results = [];
const check = async (name, fn) => {
  const at = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail, ms: Date.now() - at });
    console.log(`PASS  ${name} → ${detail}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message, ms: Date.now() - at });
    console.log(`FAIL  ${name} :: ${err.message}`);
  }
};
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// setup: clean workspace, start bridge, start real Blender with the add-on
// ---------------------------------------------------------------------------

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });

const bridge = new BlenderBridge({ port: PORT, dataDir: DATA, log: () => {} });
await bridge.start();
console.log(`bridge listening on ${BASE}`);

if (!existsSync(PYTHON)) {
  console.error(`No Blender python at ${PYTHON}. Install with: pip install bpy==5.3.0`);
  process.exit(2);
}

const blenderLog = [];
let blender = null;
let blenderExited = null;

const startBlender = () =>
  new Promise((resolve, reject) => {
    blender = spawn(PYTHON, [ADDON, '--', '--serve'], {
      env: { ...process.env, NEXO_BRIDGE_DATA: DATA, NEXO_BRIDGE_URL: BASE, PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    blenderExited = false;
    const collect = (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        if (!line.trim()) continue;
        blenderLog.push(line);
        if (blenderLog.length > 400) blenderLog.shift();
      }
    };
    blender.stdout.on('data', collect);
    blender.stderr.on('data', collect);
    blender.on('exit', () => {
      blenderExited = true;
    });
    // Wait for the add-on to actually join, not for the process to start.
    const started = Date.now();
    const wait = setInterval(() => {
      if (bridge.blender?.info) {
        clearInterval(wait);
        resolve(bridge.blender.info);
      } else if (Date.now() - started > 120000) {
        clearInterval(wait);
        reject(new Error(`Blender add-on never joined. Tail:\n${blenderLog.slice(-12).join('\n')}`));
      }
    }, 500);
  });

let token = null;
const api = async (path, options = {}) => {
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token === undefined && token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
};
const call = (command, args, extra = {}) =>
  api('/api/bridge/call', { method: 'POST', body: JSON.stringify({ command, args, ...extra }) });

/**
 * Empties the scene through the real command surface.
 *
 * `bpy` starts with the default cube/camera/light, so a test that assumes an empty
 * scene is testing its own assumption. Deleting is destructive, so this goes
 * through the approval flow exactly like a user would have to.
 */
const resetScene = async () => {
  const scene = await call('scene.inspect');
  const names = scene.body.result.objects.map((o) => o.name);
  if (!names.length) return 0;
  const blocked = await call('object.delete', { names });
  const approvalId = blocked.body.approvalId;
  await api('/api/bridge/approvals/decide', { method: 'POST', body: JSON.stringify({ id: approvalId, approve: true, decidedBy: 'qa-reset' }) });
  const done = await call('object.delete', { names }, { approvalId });
  if (done.status !== 200) throw new Error(`reset failed: ${JSON.stringify(done.body)}`);
  return names.length;
};

try {
  // -------------------------------------------------------------------------
  // 1. the Blender add-on connects and reports real capabilities
  // -------------------------------------------------------------------------
  await check('the real Blender add-on joins the bridge over WebSocket', async () => {
    const info = await startBlender();
    expect(/^\d+\.\d+/.test(info.blenderVersion), `odd version "${info.blenderVersion}"`);
    expect(info.addonVersion === '1.0.0', `add-on version ${info.addonVersion}`);
    return `Blender ${info.blenderVersion} · Python ${info.pythonVersion} · add-on ${info.addonVersion}`;
  });

  await check('capabilities are probed from the real build (API differences handled)', async () => {
    const caps = bridge.blender.info.capabilities;
    expect(Array.isArray(caps.engines) && caps.engines.length > 0, 'no engines reported');
    expect(typeof caps.draco === 'boolean', 'draco flag missing');
    return `engines [${caps.engines.join(', ')}] · eevee=${caps.eevee} · draco=${caps.draco} · smartProject=${caps.smartProject}`;
  });

  // -------------------------------------------------------------------------
  // 2. authentication
  // -------------------------------------------------------------------------
  await check('an unauthenticated call is refused (a URL is not permission)', async () => {
    const response = await api('/api/bridge/call', {
      method: 'POST',
      body: JSON.stringify({ command: 'scene.inspect' }),
      headers: { Authorization: '' },
      token: null,
    });
    expect(response.status === 401, `expected 401, got ${response.status}`);
    expect(/token/i.test(response.body.error), response.body.error);
    return `401 · ${response.body.error}`;
  });

  await check('pairing code → short-lived session token', async () => {
    const issued = await api('/api/bridge/pairing', { method: 'POST', body: '{}', token: null });
    expect(issued.status === 200, `pairing issue failed: ${issued.status}`);
    const code = issued.body.code;
    expect(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code), `odd code ${code}`);
    const claimed = await api('/api/bridge/pair', {
      method: 'POST',
      body: JSON.stringify({ code, projectId: 'proj_qa', origin: 'qa' }),
      token: null,
    });
    expect(claimed.status === 200, `claim failed: ${JSON.stringify(claimed.body)}`);
    token = claimed.body.token;
    expect(typeof token === 'string' && token.length > 20, 'no token');
    const reused = await api('/api/bridge/pair', {
      method: 'POST',
      body: JSON.stringify({ code }),
      token: null,
    });
    expect(reused.status === 401, 'a pairing code was reusable');
    return `code ${code} → token ${token.slice(0, 6)}… (single use enforced)`;
  });

  // -------------------------------------------------------------------------
  // 8. honesty: losing Blender must not look like success
  // -------------------------------------------------------------------------
  await check('a command with Blender gone is reported as a failure, not a success', async () => {
    blender.kill('SIGKILL');
    const started = Date.now();
    let gone = false;
    while (Date.now() - started < 20000) {
      if (!bridge.blender) {
        gone = true;
        break;
      }
      await sleep(200);
    }
    expect(gone, 'the bridge still thinks Blender is connected after SIGKILL');
    const response = await call('scene.inspect');
    expect(response.status === 503, `expected 503, got ${response.status}`);
    expect(response.body.ok === false, 'reported ok after Blender disappeared');
    return `503 ${response.body.code} · ${response.body.error}`;
  });

  await check('the bridge reconnects when Blender comes back', async () => {
    const info = await startBlender();
    expect(info.blenderVersion, 'no version after reconnect');
    const response = await call('scene.stats');
    expect(response.status === 200, `call after reconnect: ${response.status}`);
    return `rejoined · Blender ${info.blenderVersion} · scene has ${response.body.result.objects} objects`;
  });
  // -------------------------------------------------------------------------
  // 3. real scene work
  // -------------------------------------------------------------------------
  await check('the scene can be reset through the approval flow', async () => {
    const removed = await resetScene();
    return `${removed} default objects deleted with approval`;
  });

  await check('empty scene is inspected (real bpy state)', async () => {
    const response = await call('scene.inspect');
    expect(response.status === 200, response.body?.error);
    expect(response.body.ok, 'not ok');
    expect(response.body.result.counts.objects === 0, `expected an empty scene, got ${response.body.result.counts.objects} objects`);
    return `scene "${response.body.result.scene}" · 0 objects · Blender ${response.body.result.blender}`;
  });

  await check('objects are created with real geometry', async () => {
    const created = [];
    for (const spec of [
      { kind: 'plane', name: 'Road', size: 6, position: [0, 0, 0] },
      { kind: 'cube', name: 'Curb', size: 0.4, position: [0, 3, 0.2] },
      { kind: 'cylinder', name: 'Pole', size: 0.15, position: [2.5, 0, 0.75], scale: [1, 1, 5] },
    ]) {
      const response = await call('object.create', spec);
      expect(response.status === 200, `${spec.name}: ${response.body?.error}`);
      expect(response.body.result.triangles > 0, `${spec.name} has no triangles`);
      created.push(`${response.body.result.name}=${response.body.result.triangles}t`);
    }
    const scene = await call('scene.inspect', { includeMeshes: true });
    expect(scene.body.result.counts.objects === 3, `expected 3 objects, saw ${scene.body.result.counts.objects}`);
    return created.join(' · ');
  });

  await check('transforms are applied and read back', async () => {
    const moved = await call('object.transform', { name: 'Pole', position: [2.5, 1.2, 2.5], rotation: [0, 0, 0.3] });
    expect(moved.status === 200, moved.body?.error);
    const [x, y, z] = moved.body.result.location;
    expect(Math.abs(x - 2.5) < 1e-3 && Math.abs(y - 1.2) < 1e-3 && Math.abs(z - 2.5) < 1e-3, `located at ${x},${y},${z}`);
    return `Pole → [${moved.body.result.location.join(', ')}]`;
  });

  await check('a procedural material is built with real Principled BSDF values', async () => {
    const response = await call('material.create', {
      name: 'Asphalt',
      preset: 'asphalt',
      assignTo: 'Road',
    });
    expect(response.status === 200, response.body?.error);
    const result = response.body.result;
    expect(result.proceduralBump === true, 'no procedural bump was built');
    expect(result.assignedTo === 'Road', 'material was not assigned');
    expect(result.applied.roughness > 0.8, `roughness ${result.applied.roughness} does not read as asphalt`);
    return `Asphalt on Road · roughness ${result.applied.roughness} · bump ${result.proceduralBump} · preset ${result.preset}`;
  });

  await check('materials appear in the scene report with their values', async () => {
    const response = await call('scene.inspect', { includeMaterials: true, includeMeshes: true });
    const road = response.body.result.objects.find((o) => o.name === 'Road');
    expect(road?.materials?.length === 1, 'Road has no material in the report');
    const values = road.materials[0].values;
    expect(values.roughness > 0.8, `roughness ${values.roughness}`);
    return `Road.materials[0] = ${road.materials[0].name} · rough ${values.roughness} · preset ${values.preset}`;
  });

  await check('UV unwrap creates a real UV layer', async () => {
    const response = await call('uv.unwrap', { names: ['Road', 'Curb'], method: 'smart' });
    expect(response.status === 200, response.body?.error);
    const uvs = response.body.result.objects.map((o) => o.uvMaps.length);
    expect(uvs.every((n) => n > 0), 'an object came back without a UV map');
    return `UV layers: ${response.body.result.objects.map((o) => `${o.object}=${o.uvMaps.join('/')}`).join(', ')}`;
  });

  await check('modifiers are added and their effect is measured', async () => {
    const bevelled = await call('modifier.add', { name: 'Curb', type: 'BEVEL', width: 0.05, apply: true });
    expect(bevelled.status === 200, bevelled.body?.error);
    const before = bevelled.body.result.trianglesBefore;
    const after = bevelled.body.result.trianglesAfter;
    expect(after > before, `bevel did not add geometry (${before} → ${after})`);
    return `Curb bevel ${before}t → ${after}t (applied=${bevelled.body.result.applied})`;
  });

  await check('mesh optimisation reduces triangles without failing', async () => {
    const response = await call('mesh.optimise', { names: ['Curb'], angle: 5 });
    expect(response.status === 200, response.body?.error);
    const r = response.body.result;
    expect(r.trianglesAfter <= r.trianglesBefore, `optimise grew the mesh ${r.trianglesBefore} → ${r.trianglesAfter}`);
    return `${r.trianglesBefore}t → ${r.trianglesAfter}t (${r.savedPercent}% saved)`;
  });

  // -------------------------------------------------------------------------
  // 4. rigging + animation
  // -------------------------------------------------------------------------
  await check('a humanoid rig is built with a retarget-ready skeleton', async () => {
    const response = await call('rig.humanoid', { name: 'HeroRig', height: 1.8, position: [0, 4, 0] });
    expect(response.status === 200, response.body?.error);
    const r = response.body.result;
    expect(r.count >= 15, `only ${r.count} bones`);
    for (const bone of ['Hips', 'Spine', 'Head', 'LeftArm', 'RightUpLeg']) {
      expect(r.bones.includes(bone), `missing bone ${bone}`);
    }
    return `${r.count} bones · ${r.namingScheme}`;
  });

  await check('a walk cycle writes real keyframes on real bones', async () => {
    const response = await call('anim.action', { name: 'HeroRig', preset: 'walk', length: 32 });
    expect(response.status === 200, response.body?.error);
    const r = response.body.result;
    expect(r.keyframes > 0, 'no keyframes were inserted');
    expect(r.action === 'Nexo_walk', `action named ${r.action}`);
    return `${r.action} · ${r.frames} frames · ${r.keyframes} keys · ${r.fcurves} fcurves`;
  });

  await check('a mesh is skinned to the rig with automatic weights', async () => {
    const created = await call('object.create', { kind: 'cylinder', name: 'Body', size: 0.3, position: [0, 4, 1], scale: [1, 1, 3] });
    expect(created.status === 200, created.body?.error);
    const response = await call('rig.skin', { armature: 'HeroRig', names: ['Body'] });
    expect(response.status === 200, response.body?.error);
    const mesh = response.body.result.meshes[0];
    expect(mesh.vertexGroups > 0, 'no vertex groups → no weights');
    expect(mesh.modifiers.includes('ARMATURE'), 'no armature modifier');
    return `Body · ${mesh.vertexGroups} vertex groups · modifiers ${mesh.modifiers.join(', ')}`;
  });

  // -------------------------------------------------------------------------
  // 5. export → verify the GLB → render
  // -------------------------------------------------------------------------
  await check('the scene exports to a real GLB with valid glTF structure', async () => {
    await call('object.select', { names: ['Road', 'Curb', 'Pole'], exclusive: true });
    const response = await call('asset.export', { fileName: 'coastal-road.glb', selection: true, applyModifiers: true });
    expect(response.status === 200, response.body?.error);
    const result = response.body.result;
    const file = join(DATA, 'exports', 'coastal-road.glb');
    expect(existsSync(file), 'no file on disk');
    const bytes = readFileSync(file);
    // GLB container: magic 'glTF', version 2, then a JSON chunk.
    expect(bytes.toString('ascii', 0, 4) === 'glTF', 'not a GLB container');
    expect(bytes.readUInt32LE(4) === 2, `GLB version ${bytes.readUInt32LE(4)}`);
    const jsonLength = bytes.readUInt32LE(12);
    const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
    expect(Array.isArray(json.meshes) && json.meshes.length >= 3, `only ${json.meshes?.length} meshes`);
    expect(json.materials?.length >= 1, 'no materials in the GLB');
    expect(json.accessors?.some((a) => a.type === 'VEC2'), 'no UV (VEC2) accessor → UVs were lost');
    return `${result.fileName} · ${bytes.length} B · ${json.meshes.length} meshes · ${json.materials.length} materials · ${json.accessors.length} accessors`;
  });

  await check('the exported asset is downloadable through the bridge', async () => {
    // Asset files are self-authenticating (short-lived HMAC signature) because a
    // browser's <img>/GLTFLoader cannot attach a bearer token. Take the signed URL
    // from the authenticated listing, exactly as the Studio panel does.
    const listing = await fetch(`${BASE}/api/bridge/assets?limit=20`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    const row = (listing.assets ?? []).find((a) => a.fileName === 'coastal-road.glb');
    if (!row?.url?.includes('sig=')) throw new Error('the exported GLB has no signed URL');
    const response = await fetch(`${BASE}${row.url}`);
    // And an unsigned link must be refused.
    const unsigned = await fetch(`${BASE}/api/bridge/asset/exports/coastal-road.glb`);
    if (unsigned.status !== 401) throw new Error(`unsigned asset link was not refused (${unsigned.status})`);
    expect(response.status === 200, `download status ${response.status}`);
    expect(response.headers.get('content-type') === 'model/gltf-binary', `content-type ${response.headers.get('content-type')}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    expect(buffer.toString('ascii', 0, 4) === 'glTF', 'downloaded bytes are not a GLB');
    return `${buffer.length} B served as model/gltf-binary`;
  });

  await check('a preview renders through real EEVEE into a real PNG', async () => {
    // EEVEE compiles its shaders on first use: 25–90 s on this software GPU.
    // The point of the check is that the bridge waits for the real answer instead
    // of guessing at 20 s (that bug killed a healthy Blender — see heartbeat).
    const started = Date.now();
    // Deliberately small and few-samples: this asserts the *pipeline* (real bpy →
    // real EEVEE → real file → signed download → verified pixels), not a pretty
    // image. A 640×360 frame took ~90 s here and 180 s+ under load, which would
    // turn a correct render into a spurious timeout.
    const response = await call('render.preview', { fileName: 'road-preview.png', width: 320, height: 180, samples: 4, engine: 'BLENDER_EEVEE' });
    expect(response.status === 200, response.body?.error);
    const result = response.body.result;
    const file = join(DATA, 'renders', 'road-preview.png');
    expect(existsSync(file), 'no PNG written');
    const png = readFileSync(file);
    expect(png.toString('hex', 0, 8) === '89504e470d0a1a0a', 'not a PNG');
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    expect(width === 320 && height === 180, `PNG is ${width}×${height}`);
    expect(result.bytes === png.length, 'reported size does not match the file');
    expect(response.body.durationMs > 5000, `render took only ${response.body.durationMs} ms — suspiciously fast for EEVEE`);
    return `${result.fileName} · ${width}×${height} · ${result.bytes} B · engine ${result.engine} · ${Math.round((Date.now() - started) / 1000)}s`;
  });

  await check('the render is not a black frame', async () => {
    // Decoded in-process. Spawning a second Blender here used to squeeze the
    // add-on's Blender off an 8 GB box and fail four later checks.
    const png = decodePng(readFileSync(join(DATA, 'renders', 'road-preview.png')));
    const stats = imageStats(png);
    expect(stats.brightFraction > 0.05, `only ${(stats.brightFraction * 100).toFixed(1)}% of pixels are lit`);
    expect(stats.mean > 0.02, `mean luminance ${stats.mean.toFixed(4)} is basically black`);
    return `${(stats.brightFraction * 100).toFixed(1)}% lit · mean ${stats.mean.toFixed(4)} · ${stats.width}×${stats.height}`;
  });

  // -------------------------------------------------------------------------
  // 6. round trip: GLB back into Blender (the NEXO → Blender direction)
  // -------------------------------------------------------------------------
  await check('an asset imports back from the workspace (NEXO → Blender)', async () => {
    writeFileSync(join(DATA, 'imports', 'roundtrip.glb'), readFileSync(join(DATA, 'exports', 'coastal-road.glb')));
    const response = await call('asset.import', { fileName: 'roundtrip.glb' });
    expect(response.status === 200, response.body?.error);
    expect(response.body.result.count > 0, 'nothing was imported');
    return `${response.body.result.count} objects imported · ${response.body.result.added.slice(0, 4).join(', ')}`;
  });

  // -------------------------------------------------------------------------
  // 7. security: refusals
  // -------------------------------------------------------------------------
  // Regression from a real Studio run: a torus was requested with `radius`, which
  // torus_add does not accept, so the command failed with "keyword unrecognized".
  // Every primitive in the table must actually be creatable.
  await check('every primitive in the protocol really creates a mesh', async () => {
    const kinds = ['cube', 'plane', 'cylinder', 'cone', 'sphere', 'torus', 'circle', 'grid'];
    const made = [];
    for (const kind of kinds) {
      const response = await call('object.create', { kind, name: `Prim_${kind}`, size: 1.2, position: [0, 0, 0] });
      if (!response.body.ok) throw new Error(`${kind} failed: ${response.body.error}`);
      made.push(`${kind}=${response.body.result.triangles}t`);
    }
    // A torus is the case that broke: it must be a real ring, not an empty object.
    const torus = await call('scene.inspect', { includeMaterials: false, includeMeshes: true });
    const entry = (torus.body.result.objects ?? []).find((o) => o.name === 'Prim_torus');
    expect(entry && entry.mesh.triangles > 100, `torus has ${entry?.mesh?.triangles} triangles`);
    return made.join(' · ');
  });

  await check('an unknown command is rejected before Blender is touched', async () => {
    const response = await call('system.exec', { code: 'import os; os.system("rm -rf /")' });
    expect(response.status === 400, `expected 400, got ${response.status}`);
    expect(response.body.code === 'E_UNKNOWN_COMMAND', `code ${response.body.code}`);
    return `400 ${response.body.code} · ${response.body.error}`;
  });

  await check('arguments are validated against the command table', async () => {
    const response = await call('object.create', { kind: 'dodecahedron' });
    expect(response.status === 400, `expected 400, got ${response.status}`);
    expect(/kind/.test(response.body.error), response.body.error);
    return `400 · ${response.body.error}`;
  });

  await check('a path-escape file name is refused', async () => {
    const response = await call('asset.export', { fileName: '../../etc/passwd.glb' });
    expect(response.status === 400, `expected 400, got ${response.status}`);
    expect(response.body.code === 'E_UNSAFE_PATH', `code ${response.body.code}`);
    return `400 ${response.body.code} · ${response.body.error}`;
  });

  await check('a destructive command demands approval (428) before running', async () => {
    const response = await call('object.delete', { names: ['Pole'] });
    expect(response.status === 428, `expected 428, got ${response.status}`);
    expect(response.body.code === 'E_APPROVAL_REQUIRED', `code ${response.body.code}`);
    const scene = await call('scene.inspect');
    expect(scene.body.result.objects.some((o) => o.name === 'Pole'), 'the object was deleted without approval!');
    return `428 ${response.body.code} · Pole still present`;
  });

  await check('an approval is bound to the exact command and arguments', async () => {
    const blocked = await call('object.delete', { names: ['Pole'] });
    const approvalId = blocked.body.approvalId;
    await api('/api/bridge/approvals/decide', { method: 'POST', body: JSON.stringify({ id: approvalId, approve: true }) });
    // Same approval, different target → must be refused.
    const swapped = await call('object.delete', { names: ['Road', 'Curb'] }, { approvalId });
    expect(swapped.status === 428, `a replayed approval was accepted (${swapped.status})`);
    const scene = await call('scene.inspect');
    expect(scene.body.result.objects.some((o) => o.name === 'Road'), 'Road was deleted by a replayed approval!');
    return `replay refused · ${swapped.body.error}`;
  });

  await check('an approved destructive command runs exactly once', async () => {
    const blocked = await call('object.delete', { names: ['Pole'] });
    const approvalId = blocked.body.approvalId;
    await api('/api/bridge/approvals/decide', { method: 'POST', body: JSON.stringify({ id: approvalId, approve: true, decidedBy: 'qa' }) });
    const done = await call('object.delete', { names: ['Pole'] }, { approvalId });
    expect(done.status === 200, `approved delete failed: ${JSON.stringify(done.body)}`);
    expect(done.body.result.deleted.includes('Pole'), 'Pole not in the deleted list');
    const again = await call('object.delete', { names: ['Curb'] }, { approvalId });
    expect(again.status === 428, 'the same approval was reused');
    return `deleted ${done.body.result.deleted.join(', ')} · reuse refused`;
  });

  await check('a denied approval leaves the scene alone', async () => {
    const blocked = await call('object.delete', { names: ['Curb'] });
    await api('/api/bridge/approvals/decide', { method: 'POST', body: JSON.stringify({ id: blocked.body.approvalId, approve: false }) });
    const retry = await call('object.delete', { names: ['Curb'] }, { approvalId: blocked.body.approvalId });
    expect(retry.status === 428, `denied approval still ran (${retry.status})`);
    return `denied → ${retry.body.code}`;
  });

  await check('the audit log records what actually happened', async () => {
    const response = await api('/api/bridge/history?limit=200');
    expect(response.status === 200, `history ${response.status}`);
    const events = response.body.entries.map((e) => e.event);
    for (const needed of ['bridge-started', 'blender-connected', 'blender-joined', 'paired', 'request-denied', 'approval-requested', 'approval-granted', 'command-succeeded']) {
      expect(events.includes(needed), `audit log is missing "${needed}"`);
    }
    const secrets = JSON.stringify(response.body.entries);
    expect(!secrets.includes(token), 'the audit log leaked the session token');
    return `${response.body.entries.length} events · none contain the token`;
  });

} finally {
  try {
    blender?.kill('SIGKILL');
  } catch {
    /* gone */
  }
  await bridge.stop();
  writeFileSync(join(DATA, 'blender-addon.log'), blenderLog.join('\n'));
}

const failed = results.filter((r) => !r.ok);
console.log(`\nSUITE BL ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('\nFailures:');
  for (const f of failed) console.log(`  · ${f.name}: ${f.error}`);
  console.log(`\nBlender add-on log tail:\n${blenderLog.slice(-15).join('\n')}`);
}
writeFileSync(join(DATA, 'suite-results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
