/**
 * Automatic LOD for live Babylon meshes.
 *
 * Builds a real simplification chain (see `simplify.ts`) for any mesh big enough to
 * be worth it, keeps the coarse versions as detached vertex data, and swaps the
 * geometry on the *same* mesh as the camera moves. Swapping in place rather than
 * adding Babylon `LODLevel`s matters here: the editor selects and transforms by
 * mesh identity, so replacing the mesh object would break picking, gizmos and the
 * scene graph mid-edit.
 *
 * Everything runs once per mesh, at load or on demand — never per frame.
 */

import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { buildLodChain, type MeshData } from './simplify';
import { lodLevelFor, planLod, worthLod, type LodSlot } from './lodPlan';

export interface AutoLodOptions {
  /** Highest-detail ratios to generate. */
  ratios?: number[];
  /** Skip meshes below this triangle count. */
  minTriangles?: number;
  /** Mesh name prefixes to leave alone (skinned characters, water, terrain). */
  exclusions?: string[];
}

export interface AutoLodEntry {
  mesh: Mesh;
  slots: LodSlot[];
  /** Coarse geometry per level; index 0 is null because that is the authored mesh. */
  data: Array<MeshData | null>;
  distances: number[];
  currentLevel: number;
  /** Authored geometry, restored whenever the entry is disposed. */
  original: { positions: Float32Array; normals: Float32Array | null; indices: Uint32Array; uvs: Float32Array | null };
  /** Authored triangle count. */
  triangles: number;
}

export interface AutoLodStats {
  meshes: number;
  savedTriangles: number;
  sourceTriangles: number;
  currentTriangles: number;
  switches: number;
  buildMs: number;
}

/**
 * Engine-owned and view-dependent meshes are never simplified. `__nexo_` covers the
 * atmosphere dome, grid and helpers: they are attached to the camera, so distance
 * to them is meaningless and a coarse sky dome would visibly crack.
 */
const DEFAULT_EXCLUSIONS = [
  '__nexo', 'water', 'ocean', 'sky', 'cloud', 'atmosphere', 'terrain', 'grass',
  'foam', 'particle', 'grid', 'lod', 'gizmo',
];

function readGeometry(mesh: Mesh): AutoLodEntry['original'] | null {
  const positions = mesh.getVerticesData('position');
  const indices = mesh.getIndices();
  if (!positions || !indices) return null;
  const normals = mesh.getVerticesData('normal');
  const uvs = mesh.getVerticesData('uv');
  return {
    positions: Float32Array.from(positions),
    normals: normals ? Float32Array.from(normals) : null,
    indices: Uint32Array.from(indices),
    uvs: uvs ? Float32Array.from(uvs) : null,
  };
}

/**
 * Applies coarse geometry. UVs cannot be remapped by a vertex-collapsing
 * simplifier (the collapse merges vertices that have different UVs), so they are
 * dropped on coarse levels — the LOD levels exist to be seen from a distance where
 * a slightly wrong texture is invisible, and a wrong-but-interpolated UV set is
 * far worse than none. Normals are recomputed so lighting stays correct.
 */
function applyLevel(mesh: Mesh, data: MeshData): void {
  const vd = new VertexData();
  vd.positions = Array.from(data.positions);
  vd.indices = Array.from(data.indices);
  VertexData.ComputeNormals(vd.positions, vd.indices, (vd.normals = []));
  vd.applyToMesh(mesh, false);
}

function restoreOriginal(mesh: Mesh, original: AutoLodEntry['original']): void {
  const vd = new VertexData();
  vd.positions = Array.from(original.positions);
  vd.indices = Array.from(original.indices);
  const normals: number[] = original.normals ? Array.from(original.normals) : [];
  if (normals.length === 0) VertexData.ComputeNormals(vd.positions, vd.indices, normals);
  vd.normals = normals;
  if (original.uvs) vd.uvs = Array.from(original.uvs);
  vd.applyToMesh(mesh, false);
}

export class AutoLodManager {
  private readonly entries = new Map<string, AutoLodEntry>();
  private stats: AutoLodStats = { meshes: 0, savedTriangles: 0, sourceTriangles: 0, currentTriangles: 0, switches: 0, buildMs: 0 };
  private lastBuild = 0;

  private readonly scene: Scene;
  private readonly options: AutoLodOptions;

  constructor(scene: Scene, options: AutoLodOptions = {}) {
    this.scene = scene;
    this.options = options;
  }

  get size(): number {
    return this.entries.size;
  }

  getStats(): AutoLodStats {
    return { ...this.stats, meshes: this.entries.size };
  }

  /**
   * Builds a chain for one mesh. Returns false when the mesh is not a candidate —
   * that is a normal outcome, not an error.
   */
  build(mesh: Mesh): boolean {
    if (this.entries.has(mesh.uniqueId.toString())) return true;
    if (!mesh.getVerticesData) return false;
    const exclusions = this.options.exclusions ?? DEFAULT_EXCLUSIONS;
    const name = mesh.name.toLowerCase();
    if (exclusions.some((e) => name.includes(e))) return false;
    const original = readGeometry(mesh);
    if (!original) return false;
    const triangles = original.indices.length / 3;
    if (!worthLod(triangles, this.options.minTriangles)) return false;

    const started = performance.now();
    const source: MeshData = { positions: original.positions, indices: original.indices };
    const ratios = this.options.ratios ?? [1, 0.6, 0.3, 0.1];
    const chain = buildLodChain(source, { ratios });
    if (chain.length < 2) return false;

    mesh.refreshBoundingInfo();
    const radius = mesh.getBoundingInfo().boundingSphere.radius;
    const slots = planLod({
      radius,
      triangles,
      ratios,
      farPlane: this.scene.activeCamera?.maxZ ?? 1000,
    });
    if (slots.length < 2) return false;

    const data: Array<MeshData | null> = slots.map((slot) => {
      if (slot.ratio === 1) return null;
      const level = chain.find((c) => Math.abs(c.ratio - slot.ratio) < 1e-6) ?? chain[chain.length - 1];
      return level.mesh;
    });
    const distances = slots.map((s) => s.distance);
    const entry: AutoLodEntry = {
      mesh, slots, data, distances, currentLevel: 0, original, triangles,
    };
    this.entries.set(mesh.uniqueId.toString(), entry);
    this.stats.buildMs += performance.now() - started;
    this.stats.sourceTriangles += triangles;
    this.lastBuild = performance.now();
    return true;
  }

  /**
   * Scans a scene and builds chains for eligible meshes. Safe to call again after
   * an import; meshes already handled are skipped.
   */
  buildAll(filter?: (mesh: Mesh) => boolean): number {
    let built = 0;
    for (const mesh of this.scene.meshes) {
      if (!(mesh instanceof Mesh)) continue;
      if (filter && !filter(mesh)) continue;
      if (this.build(mesh)) built += 1;
    }
    return built;
  }

  /**
   * Per-frame: switches geometry for meshes whose distance crossed a threshold.
   * Cheap — a distance check per managed mesh and a swap only on change.
   */
  update(cameraPosition: { x: number; y: number; z: number }): number {
    let switches = 0;
    for (const entry of this.entries.values()) {
      const world = entry.mesh.getBoundingInfo().boundingSphere.centerWorld;
      const distance = Math.hypot(
        world.x - cameraPosition.x,
        world.y - cameraPosition.y,
        world.z - cameraPosition.z,
      );
      const level = lodLevelFor(distance, entry.distances);
      if (level === entry.currentLevel) continue;
      const target = entry.data[level];
      if (level > 0 && !target) continue;
      if (level === 0) restoreOriginal(entry.mesh, entry.original);
      else if (target) applyLevel(entry.mesh, target);
      entry.currentLevel = level;
      switches += 1;
    }
    this.stats.switches += switches;
    return switches;
  }

  private recount(): void {
    let current = 0;
    for (const entry of this.entries.values()) {
      current += entry.slots[entry.currentLevel]?.triangles ?? entry.triangles;
    }
    this.stats.currentTriangles = current;
    this.stats.savedTriangles = Math.max(0, this.stats.sourceTriangles - current);
  }

  /** Profiler view: triangles the managed meshes are drawing right now. */
  sample(): AutoLodStats {
    this.recount();
    return this.getStats();
  }

  /** Per-mesh detail for the editor's inspector. */
  describe(): Array<{ name: string; level: number; levels: number; triangles: number; current: number }> {
    return [...this.entries.values()].map((entry) => ({
      name: entry.mesh.name,
      level: entry.currentLevel,
      levels: entry.slots.length,
      triangles: entry.triangles,
      current: entry.slots[entry.currentLevel]?.triangles ?? entry.triangles,
    }));
  }

  disposeMesh(mesh: Mesh): void {
    const entry = this.entries.get(mesh.uniqueId.toString());
    if (!entry) return;
    this.stats.sourceTriangles = Math.max(0, this.stats.sourceTriangles - entry.triangles);
    this.entries.delete(mesh.uniqueId.toString());
  }

  dispose(): void {
    this.entries.clear();
    this.stats = { meshes: 0, savedTriangles: 0, sourceTriangles: 0, currentTriangles: 0, switches: 0, buildMs: 0 };
    this.lastBuild = 0;
  }

  get builtAt(): number {
    return this.lastBuild;
  }
}
