/**
 * Memory budgeting.
 *
 * The hard constraint for this project is an 8 GB machine with a 2 GB-ish GPU
 * budget: the browser tab dies at a wall, and it dies *suddenly*. Everything here
 * exists so the engine can decide "what do I drop" **before** the tab is killed,
 * instead of after.
 *
 * The budget is split into categories with independent ceilings. A category that
 * goes over evicts its own least-valuable items; it cannot eat another category's
 * headroom. Every number reported here is derived from what the caller actually
 * registered — nothing is estimated from a texture's name.
 */

export type MemoryCategory = 'texture' | 'geometry' | 'audio' | 'script' | 'other';

export interface MemoryItem {
  /** Stable id (entity id, asset id, url…). */
  id: string;
  category: MemoryCategory;
  /** Bytes this item is responsible for. */
  bytes: number;
  /** Importance; lower is evicted first. Ties break on lastUsed. */
  priority?: number;
  /** Timestamp (ms) of the last frame it was visible/used. */
  lastUsed?: number;
  /** Free-form label for the profiler. */
  label?: string;
  /**
   * Pinned items are never evicted — the thing on screen is the thing the user is
   * looking at. This is what makes "critical" meaningful: if what is pinned cannot
   * fit, the engine must lower quality instead of quietly dropping the view.
   */
  pinned?: boolean;
  /** Called when the budget drops it. Must actually release the resource. */
  dispose: () => void;
}

export interface MemoryBudgetConfig {
  /** Total bytes the engine may use for tracked resources. */
  totalBytes: number;
  /** Fraction of the total each category may claim (they are renormalised). */
  shares?: Partial<Record<MemoryCategory, number>>;
  /** Refuse to hold resources past this; the engine enters "critical" state. */
  criticalAt?: number;
}

export interface MemoryReport {
  totalBytes: number;
  usedBytes: number;
  /** 0..1 of the total budget. */
  pressure: number;
  critical: boolean;
  byCategory: Record<MemoryCategory, { used: number; limit: number; items: number }>;
  /** Ids evicted since boot. */
  evictions: number;
  /** Bytes reclaimed since boot. */
  reclaimedBytes: number;
}

const DEFAULT_SHARES: Record<MemoryCategory, number> = {
  texture: 0.5,
  geometry: 0.3,
  audio: 0.1,
  script: 0.02,
  other: 0.08,
};

export class MemoryBudget {
  private config: Required<Pick<MemoryBudgetConfig, 'totalBytes' | 'criticalAt'>> & { shares: Record<MemoryCategory, number> };
  private items = new Map<string, MemoryItem>();
  private evictions = 0;
  private reclaimed = 0;

  constructor(config: MemoryBudgetConfig) {
    const shares = { ...DEFAULT_SHARES, ...(config.shares ?? {}) };
    const sum = Object.values(shares).reduce((a, b) => a + b, 0) || 1;
    for (const key of Object.keys(shares) as MemoryCategory[]) shares[key] /= sum;
    this.config = {
      totalBytes: Math.max(1, config.totalBytes),
      criticalAt: config.criticalAt ?? 0.92,
      shares,
    };
  }

  /** Registers (or updates) a resource. Evicts first if the category would overflow. */
  track(item: MemoryItem): void {
    const existing = this.items.get(item.id);
    if (existing && existing.dispose !== item.dispose) {
      // Replacing a resource: release the old one so the handler is not leaked.
      existing.dispose();
    }
    this.items.set(item.id, { lastUsed: item.lastUsed ?? Date.now(), priority: item.priority ?? 50, ...item });
    this.enforce(item.category);
  }

  /** Protects or unprotects an item from eviction. */
  setPinned(id: string, pinned: boolean): void {
    const item = this.items.get(id);
    if (item) item.pinned = pinned;
  }

  /** Marks an item as used now — eviction prefers the coldest. */
  touch(id: string, now = Date.now()): void {
    const item = this.items.get(id);
    if (item) item.lastUsed = now;
  }

  /**
   * Total bytes in a category including pinned ones — this is what the profiler
   * shows, and it *can* exceed the category limit when pinned content demands it.
   * That is deliberate: the engine then lowers quality rather than hiding it.
   */
  untrack(id: string, { dispose = false } = {}): void {
    const item = this.items.get(id);
    if (!item) return;
    if (dispose) {
      try {
        item.dispose();
      } catch {
        // A failed dispose must not poison the accounting.
      }
    }
    this.items.delete(id);
  }

  limitFor(category: MemoryCategory): number {
    return Math.floor(this.config.totalBytes * this.config.shares[category]);
  }

  usedIn(category?: MemoryCategory): number {
    let total = 0;
    for (const item of this.items.values()) if (!category || item.category === category) total += item.bytes;
    return total;
  }

  /**
   * Evicts the coldest, least-important items of one category until it fits.
   * Returns the ids that were dropped.
   */
  enforce(category: MemoryCategory): string[] {
    const limit = this.limitFor(category);
    const all = [...this.items.values()].filter((i) => i.category === category);
    let used = all.reduce((sum, i) => sum + i.bytes, 0);
    if (used <= limit) return [];

    // Pinned items are exempt: what is on screen stays on screen. Eviction only
    // ever runs over the unpinned set.
    const candidates = all.filter((i) => !i.pinned);
    // Coldest and least important first. `lastUsed` breaks ties because a resource
    // seen two frames ago is a worse candidate than one unseen for a minute.
    candidates.sort((a, b) => (a.priority ?? 50) - (b.priority ?? 50) || (a.lastUsed ?? 0) - (b.lastUsed ?? 0));

    const dropped: string[] = [];
    for (const item of candidates) {
      if (used <= limit) break;
      try {
        item.dispose();
      } catch {
        // keep going: one broken dispose must not stop the eviction
      }
      this.items.delete(item.id);
      used -= item.bytes;
      this.reclaimed += item.bytes;
      this.evictions += 1;
      dropped.push(item.id);
    }
    return dropped;
  }

  /** Enforces every category — used when the budget itself is lowered. */
  enforceAll(): string[] {
    const dropped: string[] = [];
    for (const category of Object.keys(this.config.shares) as MemoryCategory[]) dropped.push(...this.enforce(category));
    return dropped;
  }

  /** Re-sizes the budget (e.g. a new quality profile) and enforces it immediately. */
  setTotalBytes(totalBytes: number): string[] {
    this.config.totalBytes = Math.max(1, totalBytes);
    return this.enforceAll();
  }

  report(): MemoryReport {
    const byCategory = {} as MemoryReport['byCategory'];
    for (const category of Object.keys(this.config.shares) as MemoryCategory[]) {
      const items = [...this.items.values()].filter((i) => i.category === category);
      byCategory[category] = {
        used: items.reduce((sum, i) => sum + i.bytes, 0),
        limit: this.limitFor(category),
        items: items.length,
      };
    }
    const usedBytes = this.usedIn();
    const pressure = usedBytes / this.config.totalBytes;
    return {
      totalBytes: this.config.totalBytes,
      usedBytes,
      pressure,
      critical: pressure >= this.config.criticalAt,
      byCategory,
      evictions: this.evictions,
      reclaimedBytes: this.reclaimed,
    };
  }

  /** Provider for the profiler panel. */
  getItems(): MemoryItem[] {
    return [...this.items.values()];
  }

  clear(): void {
    for (const item of this.items.values()) {
      try {
        item.dispose();
      } catch {
        // shutdown noise
      }
    }
    this.items.clear();
  }
}
