/**
 * The 3D library — every model the user uploads, kept forever.
 *
 * Where things live, and why:
 *   blob  → IndexedDB store `assets` (a Blob is durable; an object URL is not,
 *           and `doc.assets` alone only survives if the project is saved).
 *   meta  → IndexedDB key `library:index`, so the library is global (every
 *           project sees it) and loads before any project is opened.
 *
 * The document's asset list is mirrored from this index, so the rest of the app
 * (assets panel, AI digest, export) keeps working on the project copy while the
 * library stays the source of truth.
 */
import { idbDelete, idbGet, idbPut, storageUsage } from '../storage/db';
import { renderModelPreview } from '../engine/photo/modelPreview';
import type { AssetRecord } from '../engine/types';

const INDEX_KEY = 'library:index';
const BLOB_PREFIX = 'library:';

export interface LibraryEntry extends AssetRecord {
  /** Blob key inside the `assets` store. */
  blobKey: string;
  /** Optional GLB/GLTF, OBJ or texture data URL for instant previews. */
  preview?: string;
  /** Where the file came from — `photo` means the scene-from-photo pipeline made it. */
  source: 'upload' | 'blender' | 'ai' | 'builtin' | 'photo' | 'sketchfab';
  /** Free-form facts the importer learned (triangle count, bbox…). */
  meta?: Record<string, number | string>;
}

export interface LibraryState {
  entries: LibraryEntry[];
  loaded: boolean;
  busy: string | null;
  error: string | null;
  /** Bytes the whole origin uses vs. the quota the browser granted. */
  usage: { usage: number; quota: number } | null;
  /** True when the browser granted durable storage (`navigator.storage.persist`). */
  durable: boolean;
}

type Listener = (state: LibraryState) => void;

/** Tiny observable store: no React, no global window object, easy to test. */
class LibraryStore {
  private state: LibraryState = {
    entries: [], loaded: false, busy: null, error: null, usage: null, durable: false,
  };
  private listeners = new Set<Listener>();
  /** Entries whose thumbnail is being rendered right now (one render at a time). */
  private previewQueue = new Set<string>();
  /** Render thumbnails strictly one at a time: each one owns a WebGL context. */
  private previewChain: Promise<void> = Promise.resolve();
  /** Stable `library://` URLs handed to entities, one per entry. */
  private urls = new Map<string, string>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  get(): LibraryState {
    return this.state;
  }

  /** Clears a sticky error banner. */
  dismissError() {
    this.set({ error: null });
  }

  private set(patch: Partial<LibraryState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  /**
   * Loads the index once; safe to call from every mount.
   *
   * Also re-establishes durability and refreshes the quota readout: the library is
   * explicitly a permanent local store, so the panel has to be able to say how
   * much room is left instead of failing silently at some upload.
   */
  async load(force = false): Promise<LibraryEntry[]> {
    if (this.state.loaded && !force) return this.state.entries;
    const stored = await idbGet<{ key: string; entries: LibraryEntry[] }>('kv', INDEX_KEY);
    const entries = (stored?.entries ?? []).sort((a, b) => b.createdAt - a.createdAt);
    this.set({ entries, loaded: true });
    void this.refreshStorage();
    // Thumbnails are rendered from the model bytes, not stored at upload time for
    // older entries: backfill whatever is missing, one at a time.
    void this.ensurePreviews();
    return entries;
  }

  /**
   * Asks the browser to make this origin's storage persistent.
   *
   * Without it Chrome/Safari may evict IndexedDB under disk pressure — which for a
   * user who expects "my library never disappears" would look like data loss. The
   * answer is surfaced in the panel so the state is never a guess.
   */
  async requestDurable(): Promise<boolean> {
    try {
      const storage = navigator.storage;
      if (!storage?.persist) return false;
      const already = storage.persisted ? await storage.persisted() : false;
      const granted = already || (await storage.persist());
      this.set({ durable: granted });
      return granted;
    } catch {
      return false;
    }
  }

  /** Current usage/quota, for the storage bar in the panel. */
  async refreshStorage(): Promise<void> {
    const usage = await storageUsage();
    this.set({ usage });
  }

  /**
   * Renders thumbnails for entries that do not have one yet.
   *
   * Models show *themselves* in the library — no file names, no generic icons — so
   * every uploaded model must end up with a preview image. Rendering happens on an
   * offscreen engine one file at a time; a failure leaves the entry as it was.
   */
  async ensurePreviews(): Promise<void> {
    const missing = this.state.entries.filter((e) => e.kind === 'model' && (!e.preview || Number(e.meta?.previewResolution ?? 0) < 1024) && !this.previewQueue.has(e.id));
    for (const entry of missing) await this.attachPreview(entry);
  }

  /** Renders one entry's thumbnail and stores it. Safe to call repeatedly. */
  private async attachPreview(entry: LibraryEntry): Promise<void> {
    if (this.previewQueue.has(entry.id)) return;
    this.previewQueue.add(entry.id);
    const run = this.previewChain.then(() => this.renderPreview(entry));
    this.previewChain = run.catch(() => undefined);
    await run;
    this.previewQueue.delete(entry.id);
  }

  private async renderPreview(entry: LibraryEntry): Promise<void> {
    try {
      const blob = await this.readBlob(entry);
      if (!blob) return;
      const file = new File([blob], entry.name, { type: entry.mime });
      const preview = await renderModelPreview(file);
      if (!preview.image) return;
      const next: LibraryEntry = {
        ...entry,
        preview: preview.image,
        meta: { ...(entry.meta ?? {}), triangles: preview.triangles, previewResolution: 1024 },
      };
      this.set({ entries: this.state.entries.map((e) => (e.id === entry.id ? next : e)) });
      await this.persist();
    } catch (err) {
      console.warn('[nexo] library preview skipped', err);
    }
  }

  /** Adds a file to the library and returns the record (never throws). */
  async addFile(file: File, source: LibraryEntry['source'] = 'upload'): Promise<LibraryEntry | null> {
    const name = file.name || 'model.glb';
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const kind = inferKind(ext, file.type);
    if (kind === null) {
      this.set({ error: `"${name}" is not a 3D model, texture, HDR or audio file.` });
      return null;
    }
    const id = `lib_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const blobKey = `${BLOB_PREFIX}${id}`;
    this.set({ busy: name, error: null });
    try {
      const stored = await idbPut('assets', { key: blobKey, blob: file, name, type: file.type });
      if (!stored) {
        // IndexedDB refused (private mode / quota): keep it in this session so
        // the user is not blocked, and say so instead of pretending it saved.
        this.set({ error: 'This browser refused durable storage, so the model is only available until you reload.' });
      }
      const entry: LibraryEntry = {
        id,
        name,
        kind,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        blobKey,
        createdAt: Date.now(),
        lastUsed: Date.now(),
        tags: [source],
        source,
        meta: { stored: stored ? 'indexeddb' : 'memory' },
      };
      // A small JPEG preview makes the grid readable without decoding the GLB.
      if (kind === 'texture' || kind === 'hdr') entry.preview = await blobToDataUrl(file, 220);
      const entries = [entry, ...this.state.entries];
      this.set({ entries, loaded: true, busy: null });
      await this.persist();
      void this.refreshStorage();
      // Models render their own thumbnail *after* the file is safely stored, and
      // without blocking the next upload: a card appears immediately and fills in
      // its own image a moment later.
      if (kind === 'model') void this.attachPreview(entry);
      return entry;
    } catch (err) {
      this.set({ busy: null, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  /** Registers an already-stored asset (e.g. a Blender build served by the AI server). */
  async addRecord(entry: LibraryEntry): Promise<void> {
    const entries = [entry, ...this.state.entries.filter((e) => e.id !== entry.id)];
    this.set({ entries, loaded: true });
    await this.persist();
  }

  /**
   * Removes an entry from the library.
   *
   * Deliberately *not* wired to any button in the UI: the library is the user's
   * permanent local store ("nothing is ever deleted"), and a thumbnail grid has no
   * undo. It stays available for tests and for a future explicit "manage storage"
   * flow, where the consequence can be shown first.
   */
  async remove(id: string): Promise<void> {
    const entry = this.state.entries.find((e) => e.id === id);
    if (entry?.blobKey) await idbDelete('assets', entry.blobKey);
    this.set({ entries: this.state.entries.filter((e) => e.id !== id) });
    await this.persist();
    void this.refreshStorage();
  }

  /** The actual bytes, for importing into the scene. */
  async readBlob(entry: LibraryEntry): Promise<Blob | null> {
    const record = await idbGet<{ key: string; blob: Blob }>('assets', entry.blobKey);
    return record?.blob ?? null;
  }

  /**
   * A stable object URL for a stored model, cached per entry.
   *
   * Dropping a library card creates a `model` **entity** whose `modelUrl` points
   * here, which is what makes a dropped object behave like every other object:
   * it is listed in the outliner, saved with the project, reloadable, editable
   * and deletable. Re-importing the GLB straight into the scene (the old path)
   * produced meshes that belonged to no entity, so the left list stayed empty
   * and the object could not be selected afterwards.
   *
   * The URL is kept alive for the session on purpose: revoking it would blank a
   * model that is still in the scene document.
   */
  urlFor(entryId: string): string {
    const warm = this.urls.get(entryId);
    if (warm) return warm;
    const url = `library://${entryId}`;
    this.urls.set(entryId, url);
    return url;
  }

  /** Blob for a `library://` URL, or null when it is not a library reference. */
  async blobForUrl(url: string): Promise<Blob | null> {
    if (!url.startsWith('library://')) return null;
    const entry = this.state.entries.find((e) => e.id === url.slice('library://'.length));
    if (!entry) return null;
    return this.readBlob(entry);
  }

  async readFile(entry: LibraryEntry): Promise<File | null> {
    const blob = await this.readBlob(entry);
    if (!blob) return null;
    return new File([blob], entry.name, { type: entry.mime });
  }

  private async persist(): Promise<void> {
    await idbPut('kv', { key: INDEX_KEY, entries: this.state.entries });
  }
}

export function inferKind(ext: string, mime: string): AssetRecord['kind'] | null {
  if (['glb', 'gltf', 'obj', 'fbx', 'stl', 'ply', 'dae', '3ds'].includes(ext)) return 'model';
  if (['png', 'jpg', 'jpeg', 'webp', 'ktx2', 'basis', 'tga'].includes(ext) || mime.startsWith('image/')) return 'texture';
  if (['hdr', 'exr'].includes(ext)) return 'hdr';
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(ext) || mime.startsWith('audio/')) return 'audio';
  return null;
}

function blobToDataUrl(blob: Blob, maxSize: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.7));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    img.src = url;
  });
}

export const library = new LibraryStore();
