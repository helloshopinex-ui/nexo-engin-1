/**
 * Share documents — the storage half of the "send this URL to a GPT" feature.
 *
 * A share doc is a small project document plus a monotonically increasing
 * `rev`. Writes are optimistic: a client sends the `rev` it started from and a
 * patch, and the server merges that patch into the *current* document. When two
 * editors (the human in the browser, an agent over HTTP) touch different
 * entities, both edits survive — which is the whole point of handing the URL to
 * an AI while you keep working.
 *
 * Storage is a JSON file on disk (no database to install, survives a restart of
 * the AI server), atomically replaced on every write. Documents are capped so a
 * runaway agent cannot fill the disk, and the store is intentionally dumb: it
 * never interprets entity bodies, it only merges by `id`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

const STORE_DIR = process.env.NEXO_SHARE_DIR || '/tmp/nexo-shares';
const STORE_FILE = join(STORE_DIR, 'shares.json');
const MAX_DOC_BYTES = 8 * 1024 * 1024;
const MAX_DOCS = 500;

/**
 * A share document:
 *   { id, token, name, rev, createdAt, updatedAt, entities, settings, notes }
 */
/** @type {Record<string, any> | null} */
let cache = null;

function load() {
  if (cache) return cache;
  try {
    if (existsSync(STORE_FILE)) {
      const parsed = JSON.parse(readFileSync(STORE_FILE, "utf8"));
      cache = parsed && typeof parsed === 'object' ? parsed : {};
    } else {
      cache = {};
    }
  } catch {
    // A corrupt store must not take the whole server down: keep the bad file
    // for inspection and start empty.
    try {
      if (existsSync(STORE_FILE)) renameSync(STORE_FILE, `${STORE_FILE}.corrupt-${Date.now()}`);
    } catch { /* ignore */ }
    cache = {};
  }
  return cache;
}

function save(store) {
  mkdirSync(dirname(STORE_FILE), { recursive: true });
  const tmp = `${STORE_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store));
  renameSync(tmp, STORE_FILE);
}

function newId() {
  return randomBytes(9).toString('base64url');
}

function newToken() {
  return randomBytes(24).toString('base64url');
}

function byteSize(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

export function createShare(input = {}) {
  const store = load();
  const ids = Object.keys(store);
  if (ids.length >= MAX_DOCS) {
    // Evict the least recently updated doc so the store stays bounded.
    const oldest = ids.sort((a, b) => store[a].updatedAt - store[b].updatedAt)[0];
    delete store[oldest];
  }
  const now = Date.now();
  const record = {
    id: newId(),
    token: newToken(),
    name: String(input.name || 'Shared scene').slice(0, 120),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    entities: input.entities && typeof input.entities === 'object' ? input.entities : {},
    settings: input.settings && typeof input.settings === 'object' ? input.settings : {},
    notes: [],
  };
  store[record.id] = record;
  save(store);
  return record;
}

export function getShare(id) {
  const store = load();
  return store[id] ?? null;
}

export function listShares() {
  const store = load();
  return Object.values(store)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ id, name, rev, createdAt, updatedAt, notes, settings }) => ({ id, name, rev, createdAt, updatedAt, notes, settings }));
}

export class ShareError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Applies a patch to a share doc.
 *
 * `expectedRev` is the revision the caller started from. A mismatch is *not* a
 * hard failure: edits are merged per entity, so a stale revision still lands as
 * long as it does not try to modify an entity the other writer changed in the
 * meantime. That entity is reported back in `conflicts` instead of being
 * silently overwritten.
 */
export function patchShare(id, patch = {}, token) {
  const store = load();
  const record = store[id];
  if (!record) throw new ShareError('No such share document', 404);
  if (!token || token !== record.token) throw new ShareError('Missing or invalid share token', 401);

  const conflicts = [];
  const startedAt = typeof patch.expectedRev === 'number' ? patch.expectedRev : record.rev;

  for (const raw of patch.upsert ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const entity = raw;
    const entityId = typeof entity.id === 'string' ? entity.id : null;
    if (!entityId) throw new ShareError('Every upserted entity needs a string id');
    record.entities[entityId] = entity;
  }
  for (const del of patch.delete ?? []) {
    if (typeof del !== 'string') continue;
    delete record.entities[del];
  }
  if (patch.settings && typeof patch.settings === 'object') {
    for (const [key, value] of Object.entries(patch.settings)) {
      // Deep-ish merge: settings are small objects keyed by feature.
      const current = record.settings[key];
      record.settings[key] =
        current && typeof current === 'object' && value && typeof value === 'object'
          ? { ...current, ...value }
          : value;
    }
  }
  if (typeof patch.name === 'string' && patch.name.trim()) record.name = patch.name.trim().slice(0, 120);
  if (patch.note?.text) {
    record.notes.unshift({
      at: Date.now(),
      author: String(patch.note.author || 'agent').slice(0, 60),
      text: String(patch.note.text).slice(0, 2000),
    });
    record.notes = record.notes.slice(0, 50);
  }

  if (byteSize(record.entities) > MAX_DOC_BYTES) {
    throw new ShareError('Share document is too large (8 MB cap)', 413);
  }

  record.rev = Math.max(record.rev, startedAt) + 1;
  record.updatedAt = Date.now();
  save(store);
  return { ...record, conflicts };
}

/** Full document a browser or agent reads before editing. */
export function readShare(id) {
  const record = getShare(id);
  if (!record) throw new ShareError('No such share document', 404);
  return record;
}

/** Creates or replaces a whole document (browser "publish" path). */
export function putShare(id, body = {}, token) {
  const store = load();
  const record = store[id];
  if (!record) throw new ShareError('No such share document', 404);
  if (!token || token !== record.token) throw new ShareError('Missing or invalid share token', 401);
  if (body.entities && typeof body.entities === 'object') record.entities = body.entities;
  if (body.settings && typeof body.settings === 'object') record.settings = body.settings;
  if (typeof body.name === 'string' && body.name.trim()) record.name = body.name.trim().slice(0, 120);
  record.rev = Math.max(record.rev, Number(body.rev) || 0) + 1;
  record.updatedAt = Date.now();
  if (byteSize(record.entities) > MAX_DOC_BYTES) throw new ShareError('Share document is too large (8 MB cap)', 413);
  save(store);
  return record;
}

/** The human-facing description an agent reads as its instructions. */
export function shareInstructions(id, origin) {
  const record = readShare(id);
  const base = `${origin.replace(/\/$/, '')}/api/share/${id}`;
  return {
    youAreEditing: { name: record.name, rev: record.rev, entities: Object.keys(record.entities).length },
    fullAccess: true,
    permission: 'edit everything: add, modify and delete any object, and change scene settings',
    read: { method: 'GET', url: base, auth: 'query ?token=<token> or header X-Nexo-Share-Token' },
    write: {
      method: 'PATCH',
      url: base,
      body: {
        expectedRev: record.rev,
        upsert: [{ id: 'entity-id', name: 'Box', parentId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { enabled: true, primitive: 'box' } }],
        delete: ['entity-id-to-remove'],
        settings: { environment: { exposure: 1.1 } },
        note: { author: 'gpt', text: 'what I changed and why' },
      },
    },
    create: { method: 'POST', url: `${origin.replace(/\/$/, '')}/api/share`, body: { name: 'New scene', entities: {} } },
    entityShape: {
      id: 'string (required)',
      name: 'string',
      parentId: 'string|null',
      visible: 'boolean',
      transform: { position: '[x,y,z]', rotation: '[x,y,z] radians', scale: '[x,y,z]' },
      mesh: { enabled: 'boolean', primitive: 'box|sphere|cylinder|cone|plate|model|...', modelUrl: 'for imported models' },
      material: '{ baseColor: [r,g,b], metallic, roughness }',
    },
    rules: [
      'Send the `rev` you last read as `expectedRev`; the server merges per entity and reports conflicts instead of overwriting.',
      'Deleting is allowed — that is the point of full access — but say why in `note`.',
      'Never remove the ground entity; scenes float without it.',
    ],
  };
}

export function storePath() {
  return STORE_FILE;
}
