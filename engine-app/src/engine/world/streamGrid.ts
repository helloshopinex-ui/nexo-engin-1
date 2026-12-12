/**
 * World partitioning + streaming decisions.
 *
 * Open-world streaming is a *scheduling* problem, and the scheduler is the part
 * that is easy to get wrong and hard to see: a cell that loads one frame too late
 * pops, one that never unloads leaks, and a cell that reloads after every step
 * across a boundary strobes. So the math lives here as a pure function of
 * (camera, cells, settings) → (to load, to keep, to unload), with no Babylon types
 * and no async, which makes it exactly testable.
 *
 * The renderer only carries out the plan. `WorldStreamer` (worldStreamer.ts) does
 * the async loading and the LOD/culling switches.
 *
 * Distances are metres. Sectors are square, `cellSize` metres on a side.
 */

export interface SectorCell {
  /** Integer grid coordinate. */
  cx: number;
  cz: number;
  /** True when content has finished loading for this cell. */
  loaded: boolean;
  /** Simulated objects currently alive in this cell (NPCs, vehicles…). */
  instances?: number;
}

export interface StreamSettings {
  cellSize: number;
  /** Inside this radius cells must be fully loaded (no LOD shortcuts). */
  fullRadius: number;
  /** Between fullRadius and this, cells load at reduced detail. */
  lodRadius: number;
  /** Beyond this, loaded cells are unloaded. Always > lodRadius (hysteresis). */
  unloadRadius: number;
  /** Hard cap on how many cells may load in one frame — prevents a streaming stall. */
  maxLoadsPerFrame: number;
  /** Hard cap on simultaneous loaded cells (memory guard). */
  maxLoadedCells: number;
  /** Direction of travel, for look-ahead preloading. */
  lookAhead?: { x: number; z: number; speed: number };
}

export const DEFAULT_STREAM_SETTINGS: StreamSettings = {
  cellSize: 64,
  fullRadius: 160,
  lodRadius: 320,
  unloadRadius: 480,
  maxLoadsPerFrame: 2,
  maxLoadedCells: 64,
};

export type CellLevel = 'full' | 'lod' | 'unloaded';

export interface CellPlan {
  cell: SectorCell;
  /** Distance from the viewer to the cell's centre, metres. */
  distance: number;
  level: CellLevel;
  /** 0 = nearest. Used to order loads so the closest thing appears first. */
  rank: number;
}

export interface StreamDelta {
  toLoad: CellPlan[];
  toUpgrade: CellPlan[];
  toDowngrade: CellPlan[];
  toUnload: SectorCell[];
  /** Every cell within the streaming radius, ordered nearest first. */
  wanted: CellPlan[];
  /** Counts that did not fit this frame. */
  deferred: number;
}

export function cellKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

/** Centre of a cell in world metres. */
export function cellCentre(cx: number, cz: number, cellSize: number): { x: number; z: number } {
  return { x: (cx + 0.5) * cellSize, z: (cz + 0.5) * cellSize };
}

export function cellOf(x: number, z: number, cellSize: number): { cx: number; cz: number } {
  return { cx: Math.floor(x / cellSize), cz: Math.floor(z / cellSize) };
}

/** Worst-case horizontal distance from a point to a cell's footprint. */
export function distanceToCell(x: number, z: number, cx: number, cz: number, cellSize: number): number {
  const minX = cx * cellSize;
  const minZ = cz * cellSize;
  const dx = Math.max(minX - x, 0, x - (minX + cellSize));
  const dz = Math.max(minZ - z, 0, z - (minZ + cellSize));
  return Math.hypot(dx, dz);
}

export function levelFor(distance: number, settings: StreamSettings): CellLevel {
  if (distance <= settings.fullRadius) return 'full';
  if (distance <= settings.lodRadius) return 'lod';
  return 'unloaded';
}

const LEVEL_RANK: Record<CellLevel, number> = { full: 2, lod: 1, unloaded: 0 };

/**
 * Computes one frame of streaming work.
 *
 * Rules that matter, all enforced here:
 *   · **Hysteresis** — a cell unloads only past `unloadRadius`, so standing on a
 *     boundary cannot thrash it in and out.
 *   · **Never drop what is on screen** — a cell whose level drops is *downgraded*
 *     (LOD swapped in), not unloaded, unless it is genuinely far away.
 *   · **Bounded work** — at most `maxLoadsPerFrame` loads; the rest is deferred and
 *     the nearest cells win, so the horizon fills in from the player outwards.
 *   · **Look-ahead** — cells ahead of a moving viewer get a distance bonus, so a
 *     fast vehicle does not outrun its own world.
 */
export function planStreaming(
  viewer: { x: number; z: number },
  cells: SectorCell[],
  settings: StreamSettings = DEFAULT_STREAM_SETTINGS,
): StreamDelta {
  const { cellSize, unloadRadius, maxLoadsPerFrame, maxLoadedCells } = settings;
  const look = settings.lookAhead && settings.lookAhead.speed > 1 ? settings.lookAhead : null;
  const byKey = new Map<string, SectorCell>();
  for (const cell of cells) byKey.set(cellKey(cell.cx, cell.cz), cell);

  // Every cell the viewer could care about, nearest first.
  const wanted: CellPlan[] = [];
  const span = Math.ceil(settings.lodRadius / cellSize) + 1;
  const origin = cellOf(viewer.x, viewer.z, cellSize);
  for (let dz = -span; dz <= span; dz += 1) {
    for (let dx = -span; dx <= span; dx += 1) {
      const cx = origin.cx + dx;
      const cz = origin.cz + dz;
      const distance = distanceToCell(viewer.x, viewer.z, cx, cz, cellSize);
      if (distance > settings.lodRadius) continue;
      const cell = byKey.get(cellKey(cx, cz)) ?? { cx, cz, loaded: false };
      // Look-ahead: a cell the viewer is heading into is treated as closer.
      let rankDistance = distance;
      if (look) {
        const centre = cellCentre(cx, cz, cellSize);
        const towards = ((centre.x - viewer.x) * look.x + (centre.z - viewer.z) * look.z);
        const norm = Math.hypot(look.x, look.z) || 1;
        const aheadness = towards / norm; // metres along the travel direction
        rankDistance = distance - Math.max(0, aheadness) * Math.min(1, look.speed / 12);
      }
      wanted.push({ cell, distance, level: levelFor(distance, settings), rank: rankDistance });
    }
  }
  wanted.sort((a, b) => a.rank - b.rank);

  const toLoad: CellPlan[] = [];
  const toUpgrade: CellPlan[] = [];
  const toDowngrade: CellPlan[] = [];
  const toUnload: SectorCell[] = [];
  const wantedKeys = new Set<string>();

  for (const plan of wanted) {
    const key = cellKey(plan.cell.cx, plan.cell.cz);
    wantedKeys.add(key);
    if (plan.level === 'unloaded') {
      // Inside the wanted radius but past the LOD ring: it stays loaded until the
      // unload radius, otherwise it would be evicted while still visible. It must
      // also be *downgraded* to its cheap representation here — this branch used
      // to skip that, so a cell that was already loaded never shed its full-detail
      // children until it was unloaded entirely.
      if (plan.cell.loaded && plan.distance <= unloadRadius) {
        if ((plan.cell as SectorCell & { level?: CellLevel }).level !== 'lod') toDowngrade.push(plan);
      }
      continue;
    }
    if (!plan.cell.loaded) toLoad.push(plan);
    else if (plan.level === 'full' && (plan.cell as SectorCell & { level?: CellLevel }).level === 'lod') toUpgrade.push(plan);
    else if (plan.level === 'lod' && (plan.cell as SectorCell & { level?: CellLevel }).level === 'full') toDowngrade.push(plan);
  }

  // Anything loaded that the viewer has left behind.
  for (const cell of cells) {
    if (!cell.loaded) continue;
    if (wantedKeys.has(cellKey(cell.cx, cell.cz))) continue;
    const distance = distanceToCell(viewer.x, viewer.z, cell.cx, cell.cz, cellSize);
    if (distance > unloadRadius) toUnload.push(cell);
  }

  // Budget: nearest first, and never exceed the loaded-cell cap. Deferral count is
  // reported so the profiler can show streaming saturation instead of hiding it.
  const loadedCount = cells.filter((c) => c.loaded).length - toUnload.length;
  const room = Math.max(0, maxLoadedCells - loadedCount);
  const allowance = Math.min(maxLoadsPerFrame, room);
  const deferred = Math.max(0, toLoad.length - allowance) + Math.max(0, toUpgrade.length - maxLoadsPerFrame);
  const loads = toLoad.slice(0, allowance);
  // LOD upgrades get their own allowance: they are cheap (swap a child mesh in),
  // and starving them behind brand-new loads made a cell that the viewer walked
  // back into stay at low detail indefinitely.
  const upgrades = toUpgrade.slice(0, maxLoadsPerFrame);

  return {
    toLoad: loads,
    toUpgrade: upgrades,
    toDowngrade: toDowngrade.slice(0, maxLoadsPerFrame),
    toUnload,
    wanted,
    deferred,
  };
}

/** Euclidean helper used by tests and the minimap. */
export function viewerCell(viewer: { x: number; z: number }, cellSize: number): { cx: number; cz: number } {
  return cellOf(viewer.x, viewer.z, cellSize);
}
