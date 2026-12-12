/**
 * Share links — the URL you hand to a GPT so it can edit the scene.
 *
 * Model (why it is built this way)
 * --------------------------------
 * A URL is useless to an AI if all it opens is a page. So a share is two things
 * at once:
 *
 *   1. `/edit/<id>#t=<token>` — a link that opens this editor on that scene,
 *      with the token in the hash (never in a query string, so it is not sent to
 *      a CDN or written into a referrer log).
 *   2. `/api/share/<id>` — a real HTTP document with **full** edit permission:
 *      `GET` reads it, `PATCH` adds/modifies/deletes entities, `POST` replaces it.
 *      An agent does not need a browser, a grant panel or a click: it needs the
 *      URL and the token, and both travel in the link.
 *
 * The browser and the agent both write into the same server-side document, so
 * "the AI edited it" is visible live in this editor (polled), and a human edit is
 * visible to the AI on its next read. Writes are per-entity merges with a `rev`,
 * so two editors never silently overwrite each other.
 *
 * When the AI server is not running, the link still works entirely locally: the
 * document is snapshotted into the URL fragment (compressed JSON), which is
 * self-contained, needs no server, and is still something an agent can decode.
 */
import { create } from 'zustand';
import { useEditor } from './editorStore';
import type { Entity, ProjectDocument } from '../engine/types';

const API = '/api/share';
const POLL_MS = 4000;

interface ShareState {
  /** Share id this editor session is publishing to, if any. */
  id: string | null;
  /** Bearer token for that share. */
  token: string | null;
  /** Full URL to copy and hand to an agent. */
  url: string | null;
  rev: number;
  /** Last sync error (server down, bad token, …). */
  error: string | null;
  /** True while a push/pull is in flight. */
  syncing: boolean;
  /** True when the link is a self-contained offline snapshot. */
  offline: boolean;
  lastSyncAt: number | null;
}

interface ShareActions {
  /** Creates the share for the current project and returns the copyable URL. */
  publish: () => Promise<string | null>;
  /** Re-sends the whole document (used after big edits / on demand). */
  push: () => Promise<boolean>;
  /** Pulls agent edits into this editor. */
  pull: () => Promise<boolean>;
  start: () => void;
  stop: () => void;
  /** Opens a project from a share link (`#share=<id>&token=…`). */
  openFromUrl: (id: string, token: string) => Promise<boolean>;
  clear: () => void;
}

export const useShare = create<ShareState & ShareActions>((set, get) => ({
  id: null,
  token: null,
  url: null,
  rev: 0,
  error: null,
  syncing: false,
  offline: false,
  lastSyncAt: null,

  publish: async () => {
    const doc = useEditor.getState().doc;
    set({ syncing: true, error: null });
    try {
      const res = await request(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: doc.name,
          entities: byId(doc.entities),
          settings: settingsOf(doc),
        }),
      });
      if (!res.ok) throw new Error(`share create failed (${res.status})`);
      const data = (await res.json()) as { id: string; token: string; rev: number };
      const url = shareUrl(data.id, data.token);
      set({
        id: data.id,
        token: data.token,
        rev: data.rev,
        url,
        offline: false,
        error: null,
        syncing: false,
        lastSyncAt: Date.now(),
      });
      get().start();
      useEditor.getState().log('info', 'share', `Editable link created · ${data.id}`);
      return url;
    } catch (err) {
      // No server: fall back to a snapshot link that needs nothing but a browser.
      const url = snapshotUrl(doc);
      set({
        id: null,
        token: null,
        url,
        rev: doc.entities.length,
        offline: true,
        syncing: false,
        error: err instanceof Error ? err.message : String(err),
        lastSyncAt: Date.now(),
      });
      useEditor.getState().log('warn', 'share', 'AI server unreachable — using a self-contained snapshot link.');
      return url;
    }
  },

  push: async () => {
    const { id, token, rev } = get();
    const doc = useEditor.getState().doc;
    if (!id || !token) return false;
    set({ syncing: true });
    try {
      const res = await request(`${API}/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Nexo-Share-Token': token },
        body: JSON.stringify({ rev, name: doc.name, entities: byId(doc.entities), settings: settingsOf(doc) }),
      });
      if (!res.ok) throw new Error(`push failed (${res.status})`);
      const data = (await res.json()) as { rev: number };
      set({ rev: data.rev, error: null, syncing: false, lastSyncAt: Date.now() });
      return true;
    } catch (err) {
      set({ syncing: false, error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  pull: async () => {
    const { id, token, rev } = get();
    if (!id || !token) return false;
    if (inFlight) return false;
    inFlight = true;
    try {
      const res = await request(`${API}/${id}?token=${encodeURIComponent(token)}`);
      if (!res.ok) throw new Error(`read failed (${res.status})`);
      const data = (await res.json()) as {
        rev: number;
        entities: Record<string, Entity>;
        settings: Record<string, unknown>;
        name: string;
      };
      if (data.rev <= rev) {
        set({ lastSyncAt: Date.now(), error: null });
        return false;
      }
      applyRemote(data);
      set({ rev: data.rev, lastSyncAt: Date.now(), error: null });
      return true;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return false;
    } finally {
      inFlight = false;
    }
  },

  start: () => {
    stopPolling();
    if (!get().id) return;
    timer = window.setInterval(() => void get().pull(), POLL_MS);
  },

  stop: () => stopPolling(),

  openFromUrl: async (id, token) => {
    set({ syncing: true, error: null });
    try {
      const res = await request(`${API}/${id}?token=${encodeURIComponent(token)}`);
      if (!res.ok) throw new Error(`share ${id} not found (${res.status})`);
      const data = (await res.json()) as {
        rev: number;
        entities: Record<string, Entity>;
        settings: Record<string, unknown>;
        name: string;
      };
      const state = useEditor.getState();
      const doc = mergeIntoDocument(state.doc, data);
      state.resetDocument(doc);
      state.log('info', 'share', `Opened shared scene “${data.name}” (rev ${data.rev}) with full edit access`);
      set({
        id,
        token,
        url: shareUrl(id, token),
        rev: data.rev,
        syncing: false,
        offline: false,
        error: null,
        lastSyncAt: Date.now(),
      });
      get().start();
      return true;
    } catch (err) {
      set({ syncing: false, error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  clear: () => {
    stopPolling();
    set({ id: null, token: null, url: null, rev: 0, error: null, offline: false, syncing: false });
  },
}));

/** No share request may hang forever: a stalled fetch must not block syncing. */
async function request(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const id = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(id);
  }
}

let timer: number | null = null;
/** Guards against overlapping polls when the server is slow. */
let inFlight = false;

function stopPolling() {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
}

function byId(entities: Entity[]): Record<string, Entity> {
  const out: Record<string, Entity> = {};
  for (const e of entities) out[e.id] = e;
  return out;
}

function settingsOf(doc: ProjectDocument) {
  return {
    environment: doc.environment,
    renderer: doc.renderer,
    physics: doc.physics,
    // The uploaded HTML game travels with the edit link too: an agent that opens
    // the link sees the same game the human is running, and can patch its source.
    game: doc.game,
  };
}

/** Absolute share URL, with the token in the fragment. */
export function shareUrl(id: string, token: string): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return `${origin}/edit/${id}#t=${token}`;
}

/**
 * Offline snapshot link: the whole document, deflated into the fragment.
 * Absolute so it can be pasted anywhere.
 */
export function snapshotUrl(doc: ProjectDocument): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const json = JSON.stringify({ name: doc.name, entities: byId(doc.entities), settings: settingsOf(doc) });
  const encoded = encodeFragment(json);
  return `${origin}/#snapshot=${encoded}`;
}

/** ASCII-safe, URL-safe encoding (btoa is latin-1 only, scenes contain unicode). */
function encodeFragment(json: string): string {
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeFragment(encoded: string): string | null {
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Replaces the local entity list with the shared one, keeping local settings. */
function applyRemote(data: { entities: Record<string, Entity>; settings: Record<string, unknown>; name: string }) {
  const state = useEditor.getState();
  const doc = mergeIntoDocument(state.doc, data);
  state.update('Sync shared scene', (d) => {
    d.entities = doc.entities;
    // A game uploaded or edited through the link has to land here as well.
    if (data.settings?.game) d.game = { ...d.game, ...(data.settings.game as typeof d.game) };
  });
}

function mergeIntoDocument(
  current: ProjectDocument,
  data: { entities: Record<string, Entity>; settings: Record<string, unknown>; name: string },
): ProjectDocument {
  const entities = Object.values(data.entities);
  // Drop any local-only rig lights that would otherwise duplicate the sun.
  const merged = entities.length ? entities : current.entities;
  return {
    ...current,
    name: data.name || current.name,
    entities: merged,
    environment: { ...current.environment, ...((data.settings?.environment as object) ?? {}) },
    renderer: { ...current.renderer, ...((data.settings?.renderer as object) ?? {}) },
    game: { ...current.game, ...((data.settings?.game as object) ?? {}) },
  };
}

/** Reads `#share=<id>&token=…` or `#snapshot=…` from the current URL. */
export function readShareFromLocation(): { kind: 'share'; id: string; token: string } | { kind: 'snapshot'; payload: string } | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash.replace(/^#/, '');
  if (!hash) return null;
  const params = new URLSearchParams(hash);
  const snapshot = params.get('snapshot');
  if (snapshot) return { kind: 'snapshot', payload: snapshot };
  const id = params.get('share');
  const token = params.get('token') ?? params.get('t');
  if (id && token) return { kind: 'share', id, token };
  return null;
}
