import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STREAM_SETTINGS,
  cellOf,
  distanceToCell,
  levelFor,
  planStreaming,
  type SectorCell,
  type StreamSettings,
} from '../engine/world/streamGrid';
import { MemoryBudget } from '../engine/core/memoryBudget';

const settings: StreamSettings = { ...DEFAULT_STREAM_SETTINGS, cellSize: 100, fullRadius: 150, lodRadius: 350, unloadRadius: 500, maxLoadsPerFrame: 2, maxLoadedCells: 40 };

describe('world partitioning', () => {
  it('maps world metres to cells and back', () => {
    expect(cellOf(0, 0, 100)).toEqual({ cx: 0, cz: 0 });
    expect(cellOf(99.9, 100.1, 100)).toEqual({ cx: 0, cz: 1 });
    expect(cellOf(-1, -101, 100)).toEqual({ cx: -1, cz: -2 });
  });

  it('measures distance to the cell footprint, not its centre', () => {
    // Standing inside a cell: distance is zero, so it is always "full".
    expect(distanceToCell(50, 50, 0, 0, 100)).toBe(0);
    // 10 m east of the cell that ends at x=100.
    expect(distanceToCell(110, 50, 0, 0, 100)).toBeCloseTo(10, 5);
    // Diagonal corner.
    expect(distanceToCell(130, 140, 0, 0, 100)).toBeCloseTo(Math.hypot(30, 40), 5);
  });

  it('picks a level from the radius rings', () => {
    expect(levelFor(0, settings)).toBe('full');
    expect(levelFor(150, settings)).toBe('full');
    expect(levelFor(151, settings)).toBe('lod');
    expect(levelFor(350, settings)).toBe('lod');
    expect(levelFor(351, settings)).toBe('unloaded');
  });
});

describe('streaming plan', () => {
  it('loads the nearest cells first and defers the rest', () => {
    const plan = planStreaming({ x: 50, z: 50 }, [], settings);
    expect(plan.toLoad.length).toBe(2); // budget respected
    expect(plan.deferred).toBeGreaterThan(0); // and the overflow is reported, not hidden
    const d0 = distanceToCell(50, 50, plan.toLoad[0].cell.cx, plan.toLoad[0].cell.cz, settings.cellSize);
    const d1 = distanceToCell(50, 50, plan.toLoad[1].cell.cx, plan.toLoad[1].cell.cz, settings.cellSize);
    expect(d0).toBeLessThanOrEqual(d1);
    expect(d0).toBe(0); // the cell under the viewer comes first
  });

  it('does not reload cells that are already loaded', () => {
    const cells: SectorCell[] = [{ cx: 0, cz: 0, loaded: true, level: 'full' } as SectorCell];
    const plan = planStreaming({ x: 50, z: 50 }, cells, settings);
    expect(plan.toLoad.some((p) => p.cell.cx === 0 && p.cell.cz === 0)).toBe(false);
  });

  it('unloads only past the unload radius — hysteresis prevents thrash', () => {
    // A cell loaded at 400 m (inside the LOD ring, still wanted).
    const near: SectorCell[] = [{ cx: 4, cz: 0, loaded: true }];
    const nearPlan = planStreaming({ x: 50, z: 50 }, near, settings);
    expect(nearPlan.toUnload).toHaveLength(0);

    // The same cell once it is genuinely behind the viewer. Cell 4 spans
    // x=400..500, so at x=1100 its footprint is 600 m away — past the 500 m
    // unload radius, while at x=900 it would still be 400 m (inside the ring).
    const farPlan = planStreaming({ x: 1100, z: 50 }, near, settings);
    expect(farPlan.toUnload.some((c) => c.cx === 4 && c.cz === 0)).toBe(true);
  });

  it('never unloads something still inside the LOD ring, and downgrades it', () => {
    // Cell 3 spans x=300..400, so from x=50 it is 250 m away: inside the LOD ring.
    const cells: SectorCell[] = [{ cx: 3, cz: 0, loaded: true, level: 'full' } as SectorCell];
    const plan = planStreaming({ x: 50, z: 50 }, cells, settings);
    expect(plan.toUnload).toHaveLength(0);
    // Its detail is dropped rather than the cell being evicted.
    expect(plan.toDowngrade.some((p) => p.cell.cx === 3 && p.cell.cz === 0)).toBe(true);
  });

  it('downgrades a loaded cell once it drifts out to the LOD ring', () => {
    // Loaded at full detail, then the viewer walks 250 m away from it.
    const cells: SectorCell[] = [{ cx: 0, cz: 0, loaded: true, level: 'full' } as SectorCell];
    const plan = planStreaming({ x: 300, z: 50 }, cells, settings);
    expect(plan.toUnload).toHaveLength(0);
    expect(plan.toDowngrade.some((p) => p.cell.cx === 0 && p.cell.cz === 0)).toBe(true);
  });

  it('upgrades a cell back to full when the viewer returns to it', () => {
    const cells: SectorCell[] = [{ cx: 0, cz: 0, loaded: true, level: 'lod' } as SectorCell];
    const plan = planStreaming({ x: 50, z: 50 }, cells, settings);
    expect(plan.toUpgrade.some((p) => p.cell.cx === 0 && p.cell.cz === 0)).toBe(true);
  });

  it('respects the loaded-cell cap even when the budget allows more loads', () => {
    const cells: SectorCell[] = Array.from({ length: 40 }, (_, i) => ({ cx: i - 20, cz: 0, loaded: true }));
    // Cells are unloaded first, and only then may new ones load — the cap counts
    // what will still be loaded after this frame's unloads, not what is on disk now.
    const plan = planStreaming({ x: 50, z: 50 }, cells, settings);
    expect(plan.toUnload.length).toBeGreaterThan(0); // sheds the far ones
    const stillLoaded = 40 - plan.toUnload.length;
    expect(stillLoaded + plan.toLoad.length).toBeLessThanOrEqual(settings.maxLoadedCells);
  });

  it('preloads ahead of a fast viewer', () => {
    const still = planStreaming({ x: 50, z: 50 }, [], { ...settings, maxLoadsPerFrame: 1 });
    const moving = planStreaming(
      { x: 50, z: 50 },
      [],
      { ...settings, maxLoadsPerFrame: 1, lookAhead: { x: 1, z: 0, speed: 12 } },
    );
    // Driving east: the first cell picked should not be behind the viewer.
    expect(moving.toLoad[0].cell.cx).toBeGreaterThanOrEqual(still.toLoad[0].cell.cx);
    expect(moving.toLoad[0].cell.cx).toBeGreaterThan(0);
  });

  it('reports every wanted cell with its level, for the minimap/debug view', () => {
    const plan = planStreaming({ x: 50, z: 50 }, [], settings);
    expect(plan.wanted.length).toBeGreaterThan(4);
    expect(plan.wanted.every((w) => w.level === 'full' || w.level === 'lod')).toBe(true);
    // Ordered nearest-first by rank.
    for (let i = 1; i < plan.wanted.length; i += 1) {
      expect(plan.wanted[i].rank).toBeGreaterThanOrEqual(plan.wanted[i - 1].rank);
    }
  });
});

describe('memory budget', () => {
  const MB = 1024 * 1024;

  it('splits the total between categories', () => {
    const budget = new MemoryBudget({ totalBytes: 1000 * MB });
    const report = budget.report();
    const sum = Object.values(report.byCategory).reduce((a, c) => a + c.limit, 0);
    expect(Math.abs(sum - 1000 * MB)).toBeLessThan(1024);
    expect(report.byCategory.texture.limit).toBeGreaterThan(report.byCategory.geometry.limit);
  });

  it('evicts the coldest, least-important resource when a category overflows', () => {
    const budget = new MemoryBudget({ totalBytes: 100 * MB, shares: { texture: 0.5, geometry: 0.5, audio: 0, script: 0, other: 0 } });
    const disposed: string[] = [];
    const mk = (id: string, bytes: number, priority: number, lastUsed: number) => ({
      id,
      category: 'texture' as const,
      bytes,
      priority,
      lastUsed,
      dispose: () => disposed.push(id),
    });
    budget.track(mk('important-recent', 20 * MB, 90, 9000));
    budget.track(mk('cold-old', 20 * MB, 10, 1000));
    budget.track(mk('cold-new', 20 * MB, 10, 5000));
    // Texture limit is 50 MB. 80 MB are held, so eviction runs until the category
    // fits: both cold entries go, the important recent one and the newcomer stay.
    budget.track(mk('newcomer', 20 * MB, 80, 9999));
    expect(disposed).toEqual(['cold-old', 'cold-new']);
    expect(budget.report().evictions).toBe(2);
    expect(budget.report().reclaimedBytes).toBe(40 * MB);
    expect(budget.usedIn('texture')).toBe(40 * MB); // important + newcomer
  });

  it('reports pressure and a critical state before the tab dies', () => {
    const budget = new MemoryBudget({ totalBytes: 100 * MB, criticalAt: 0.9 });
    budget.track({ id: 'a', category: 'geometry', bytes: 29 * MB, dispose: () => {} });
    const report = budget.report();
    expect(report.pressure).toBeCloseTo(0.29, 2);
    expect(report.critical).toBe(false);

    // What the tab is showing must never be thrown away to make room. Pinned
    // content is exempt from eviction, so the budget can be genuinely exceeded —
    // that is the signal that quality has to drop instead.
    for (let i = 0; i < 12; i += 1) {
      budget.track({ id: `vis${i}`, category: 'texture', bytes: 7 * MB, pinned: true, dispose: () => {} });
    }
    const tight = budget.report();
    expect(tight.usedBytes).toBeGreaterThan(tight.totalBytes);
    expect(tight.pressure).toBeGreaterThan(1);
    expect(tight.critical).toBe(true);
    // Nothing pinned was dropped.
    expect(tight.byCategory.texture.items).toBe(12);
  });

  it('does not let one category eat another’s headroom', () => {
    const budget = new MemoryBudget({ totalBytes: 100 * MB, shares: { texture: 0.5, geometry: 0.5, audio: 0, script: 0, other: 0 } });
    const disposed: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      budget.track({ id: `t${i}`, category: 'texture', bytes: 10 * MB, priority: 50, lastUsed: i, dispose: () => disposed.push(`t${i}`) });
    }
    budget.track({ id: 'g', category: 'geometry', bytes: 40 * MB, dispose: () => {} });
    expect(budget.usedIn('texture')).toBeLessThanOrEqual(50 * MB);
    expect(budget.usedIn('geometry')).toBe(40 * MB); // untouched by texture pressure
    expect(disposed.length).toBeGreaterThan(0);
  });

  it('disposes the previous handler when a resource is replaced', () => {
    const budget = new MemoryBudget({ totalBytes: 100 * MB });
    const first = vi.fn();
    const second = vi.fn();
    budget.track({ id: 'tex', category: 'texture', bytes: 1 * MB, dispose: first });
    budget.track({ id: 'tex', category: 'texture', bytes: 2 * MB, dispose: second });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(budget.usedIn('texture')).toBe(2 * MB);
  });

  it('contains a dispose that throws', () => {
    const budget = new MemoryBudget({ totalBytes: 10 * MB, shares: { texture: 0.5, geometry: 0.5, audio: 0, script: 0, other: 0 } });
    budget.track({ id: 'bad', category: 'texture', bytes: 10 * MB, priority: 0, lastUsed: 0, dispose: () => { throw new Error('nope'); } });
    budget.track({ id: 'good', category: 'texture', bytes: 10 * MB, priority: 90, lastUsed: 9, dispose: () => {} });
    // The bad one is dropped first and its throw does not stop the eviction.
    expect(budget.usedIn('texture')).toBeLessThanOrEqual(5 * MB);
  });
});
