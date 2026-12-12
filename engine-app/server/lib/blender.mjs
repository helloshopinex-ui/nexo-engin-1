/**
 * Blender bridge (Node side).
 *
 * Spawns `server/blender/blender_bridge.py` on demand and speaks one-JSON-per-line
 * over stdio. The bridge runs headless Blender (bpy) and exports GLB assets,
 * which the browser then imports through the engine's real GLTF importer.
 *
 * The AI can only request the audited operations the Python worker exposes
 * (info / build / template). It cannot pass code, paths or shell arguments.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { dirname, join, normalize, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'blender', 'blender_bridge.py');

export const OUT_DIR = process.env.NEXO_BLENDER_OUT || '/tmp/nexo-blender';

/** Finds a Python that has bpy installed: explicit override, repo venv, system. */
function pythonCandidates() {
  const list = [];
  if (process.env.NEXO_BLENDER_PYTHON) list.push(process.env.NEXO_BLENDER_PYTHON);
  list.push(join(here, '..', '..', '..', '.venv', 'bin', 'python'));
  list.push('.venv/bin/python');
  list.push('python3');
  list.push('python');
  return list;
}

let child = null;
let childPython = null;
let buffer = '';
let nextId = 1;
const pending = new Map();
let availability = null; // { ok, blender, python, templates, error }

function spawnBridge(python) {
  const proc = spawn(python, [script], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NEXO_BLENDER_OUT: OUT_DIR, PYTHONUNBUFFERED: '1' },
  });
  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let payload;
      try {
        payload = JSON.parse(line);
      } catch {
        continue; // stray log line — ignore rather than crash the pipeline
      }
      const entry = pending.values().next().value;
      if (entry) {
        pending.delete(entry.id);
        clearTimeout(entry.timer);
        entry.resolve(payload);
      }
    }
  });
  // bpy writes progress noise to stderr; keep the last lines for diagnostics only.
  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (process.env.NEXO_BLENDER_VERBOSE) process.stderr.write(`[blender] ${text}`);
  });
  // A missing Python (a fresh container, a wiped .venv) must not take the whole
  // AI server down: that would also kill unrelated features such as the share
  // documents, whose links the user is told to hand to an agent. `spawn` reports
  // the failure as an `error` event, and an unhandled one is a fatal exception.
  let failed = false;
  const fail = (reason) => {
    if (failed) return;
    failed = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
    child = null;
    availability = { ok: false, error: reason, templates: [] };
  };
  proc.on('error', (err) => fail(`Blender worker could not start: ${err.message}`));
  proc.on('exit', (code) => fail(`Blender worker exited (code ${code}) before answering`));
  return proc;
}

function call(payload, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    if (!child) reject(new Error('Blender worker is not running'));
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Blender worker timed out after ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    pending.set(id, { id, resolve, reject, timer });
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  });
}

/** Lazily probes Python candidates until one can import bpy. */
export async function blenderStatus(force = false) {
  if (availability && !force) return availability;
  if (!existsSync(script)) {
    availability = { ok: false, error: 'blender_bridge.py is missing', templates: [] };
    return availability;
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const errors = [];
  for (const python of pythonCandidates()) {
    try {
      if (!child) {
        child = spawnBridge(python);
        childPython = python;
      }
      const info = await call({ op: 'info' }, 45_000);
      if (info?.ok) {
        availability = {
          ok: true,
          blender: info.blender,
          python: info.python,
          engine: info.engine,
          templates: info.templates ?? [],
          pythonPath: python,
          outputDir: OUT_DIR,
        };
        return availability;
      }
      errors.push(`${python}: ${info?.error ?? 'no info'}`);
    } catch (err) {
      errors.push(`${python}: ${err.message}`);
      if (child) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        child = null;
      }
    }
  }
  availability = {
    ok: false,
    error: `No Python with the bpy module found (${errors.slice(0, 3).join(' | ')})`,
    hint: 'pip install bpy   # or set NEXO_BLENDER_PYTHON=/path/to/python',
    templates: [],
  };
  return availability;
}

/** Builds one asset and returns its metadata (file name is served by the API). */
export async function buildAsset({ template, name, objects } = {}) {
  const status = await blenderStatus();
  if (!status.ok) {
    const err = new Error(`Blender is unavailable: ${status.error}`);
    err.code = 'blender-unavailable';
    throw err;
  }
  const safeName = String(name || template || 'nexo_asset')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 48);
  const req = template ? { op: 'template', template, name: safeName } : { op: 'build', name: safeName, objects };
  const result = await call(req, 180_000);
  if (!result?.ok) {
    const err = new Error(result?.error ?? 'Blender build failed');
    err.code = 'blender-build-failed';
    err.detail = result;
    throw err;
  }
  return {
    ...result,
    url: `/api/ai/blender/file/${encodeURIComponent(result.file)}`,
    python: childPython,
  };
}

/** Lists previously generated assets (newest first). */
export function listAssets(limit = 20) {
  try {
    return readdirSync(OUT_DIR)
      .filter((f) => f.endsWith('.glb'))
      .map((f) => ({ name: f, bytes: statSync(join(OUT_DIR, f)).size, url: `/api/ai/blender/file/${encodeURIComponent(f)}` }))
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(0, limit);
  } catch {
    return [];
  }
}

/** Safe static file handle for a generated asset (no path traversal). */
export function openAsset(file) {
  const safe = basename(normalize(String(file || '')));
  if (!/^[a-z0-9_-]+\.glb$/i.test(safe)) return null;
  const full = join(OUT_DIR, safe);
  if (!existsSync(full)) return null;
  return { path: full, stream: createReadStream(full), size: statSync(full).size, name: safe };
}

export function shutdownBridge() {
  if (!child) return;
  try {
    child.stdin.write('quit\n');
    child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  child = null;
}
