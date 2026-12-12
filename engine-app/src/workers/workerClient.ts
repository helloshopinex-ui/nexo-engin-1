import { uid } from '../engine/ids';
import type { TerrainJob, WorkerJob, WorkerResult } from './noise.worker';

/**
 * Typed promise wrapper around the terrain worker, with cancellation and a
 * graceful main-thread fallback when workers are unavailable.
 */
export class TerrainWorkerClient {
  private worker: Worker | null = null;
  private pending = new Map<string, { resolve: (r: WorkerResult) => void; reject: (e: Error) => void }>();
  private supported = typeof Worker !== 'undefined';

  constructor() {
    if (!this.supported) return;
    try {
      this.worker = new Worker(new URL('./noise.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<WorkerResult>) => {
        const entry = this.pending.get(e.data.id);
        if (entry) {
          entry.resolve(e.data);
          this.pending.delete(e.data.id);
        }
      };
      this.worker.onerror = (e) => {
        console.warn('[nexo] terrain worker error', e.message);
        this.supported = false;
      };
    } catch (err) {
      console.warn('[nexo] worker unavailable, using main thread', err);
      this.supported = false;
    }
  }

  get isWorkerBacked() {
    return this.supported && !!this.worker;
  }

  generateTerrain(options: Omit<TerrainJob, 'type' | 'id'>): Promise<WorkerResult | null> {
    if (!this.worker) return Promise.resolve(null);
    const id = uid('terrain');
    const job: WorkerJob = { type: 'terrain', id, ...options };
    return new Promise((resolve) => {
      this.pending.set(id, { resolve, reject: () => resolve(null) });
      this.worker!.postMessage({ job });
    });
  }

  cancel(id: string) {
    this.worker?.postMessage({ cancel: id });
    this.pending.delete(id);
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

/** Shared worker instance — one thread serves all generators. */
export const terrainClient = new TerrainWorkerClient();
