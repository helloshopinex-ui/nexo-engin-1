/**
 * IndexedDB access layer.
 *
 * A single database with five stores:
 *   projects   — project documents + summaries
 *   versions   — gzip-compressed project snapshots (version history)
 *   assets     — binary asset blobs (models, textures, audio)
 *   kv         — small key/value records (users, sessions, settings)
 *   builds     — build job records and artefacts
 *
 * All access is promise based and fails soft: if IndexedDB is unavailable (e.g.
 * private mode with storage blocked) the app keeps working in memory and reports
 * the limitation through the returned `available` flag.
 */
import { gzipSync, gunzipSync, strToU8, strFromU8 } from 'fflate';

export const DB_NAME = 'nexo-engine';
export const DB_VERSION = 2;

export type StoreName = 'projects' | 'versions' | 'assets' | 'kv' | 'builds';

let dbPromise: Promise<IDBDatabase | null> | null = null;
let available = true;

export function storageAvailable(): boolean {
  return available && typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      available = false;
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      available = false;
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('versions')) {
        const store = db.createObjectStore('versions', { keyPath: 'key' });
        store.createIndex('projectId', 'projectId');
      }
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('builds')) db.createObjectStore('builds', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      available = false;
      resolve(null);
    };
    request.onblocked = () => {
      available = false;
      resolve(null);
    };
  });
  return dbPromise;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | null): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        try {
          const transaction = db.transaction(store, mode);
          const objectStore = transaction.objectStore(store);
          const request = fn(objectStore);
          if (!request) {
            resolve(null);
            return;
          }
          request.onsuccess = () => resolve(request.result as T);
          request.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

export async function idbGet<T>(store: StoreName, key: string): Promise<T | null> {
  return tx<T>(store, 'readonly', (s) => s.get(key) as IDBRequest<T>);
}

export async function idbPut<T extends object>(store: StoreName, value: T): Promise<boolean> {
  const result = await tx(store, 'readwrite', (s) => s.put(value) as IDBRequest<IDBValidKey>);
  return result !== null;
}

export async function idbDelete(store: StoreName, key: string): Promise<boolean> {
  const result = await tx(store, 'readwrite', (s) => {
    s.delete(key);
    return null;
  });
  void result;
  return true;
}

export async function idbGetAll<T>(store: StoreName): Promise<T[]> {
  const result = await tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
  return result ?? [];
}

export async function idbCount(store: StoreName): Promise<number> {
  const result = await tx<number>(store, 'readonly', (s) => s.count());
  return result ?? 0;
}

// --- compression helpers ---------------------------------------------------

/** Compresses a JSON-serialisable document to a gzip Uint8Array. */
export function compressDoc(doc: unknown): Uint8Array {
  return gzipSync(strToU8(JSON.stringify(doc)), { level: 6 });
}

export function decompressDoc<T>(bytes: Uint8Array): T | null {
  try {
    return JSON.parse(strFromU8(gunzipSync(bytes))) as T;
  } catch {
    return null;
  }
}

/** Storage quota information (used by the memory panel). */
export async function storageUsage(): Promise<{ usage: number; quota: number } | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  try {
    const est = await navigator.storage.estimate();
    return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
  } catch {
    return null;
  }
}

export async function clearAllData(): Promise<void> {
  for (const store of ['projects', 'versions', 'assets', 'kv', 'builds'] as StoreName[]) {
    const all = await idbGetAll<{ key?: string; id?: string }>(store);
    for (const item of all) {
      const key = item.key ?? item.id;
      if (key) await idbDelete(store, key);
    }
  }
}
