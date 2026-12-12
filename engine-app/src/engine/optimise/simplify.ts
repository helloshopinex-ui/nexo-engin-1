/**
 * Mesh simplification — quadric error metric (QEM) edge collapse.
 *
 * This is the maths that makes "auto LOD" real: given an indexed triangle mesh we
 * produce a lower-polygon version that keeps the shape, then the streaming planner
 * swaps those versions in by distance. Without this, an LOD level is just a lie in
 * a settings panel.
 *
 * The classic reference is Garland & Heckbert, "Surface Simplification Using
 * Quadric Error Metrics" (SIGGRAPH '97):
 *
 *   - every triangle defines a plane (a, b, c, d) with a² + b² + c² = 1
 *   - its quadric is Q = [a b c d]ᵀ[a b c d] — a 10-value symmetric 4×4 matrix
 *   - a vertex's quadric is the sum of the planes of the triangles touching it
 *   - collapsing an edge (u,v) has cost (p)ᵀ(Q_u + Q_v)(p) at the placement p,
 *     which is exactly the squared distance of p from all those planes
 *
 * Collapsing the cheapest edge first therefore removes geometry that is closest to
 * being flat, which is what you want: it spends the polygon budget where the
 * silhouette actually bends.
 *
 * Deliberate details:
 *   - boundary edges get a heavy planar constraint so holes and open meshes keep
 *     their rim instead of melting inward (a common source of "LOD looks broken")
 *   - a collapse is rejected if it would flip any face normal or create a
 *     degenerate triangle, so the result never self-intersects visually
 *   - the heap uses version stamps instead of a decrease-key: a vertex that has
 *     moved since an entry was pushed simply invalidates that entry when popped
 */

export interface MeshData {
  /** xyz per vertex, length = vertexCount * 3. */
  positions: Float32Array | number[];
  /** Triangle indices, length = triangleCount * 3. */
  indices: Uint32Array | number[];
}

export interface SimplifyOptions {
  /**
   * Planes of boundary edges are scaled by this when building quadrics. Higher
   * keeps the silhouette, lower lets the rim move. 1000 is the value from the
   * original paper's open-mesh discussion.
   */
  boundaryWeight?: number;
  /** Collapses whose quadric cost exceeds this are skipped (0 = no limit). */
  maxCost?: number;
  /** Hard floor so "ratio 0" cannot explode into degenerate output. */
  minTriangles?: number;
}

const MAX_QUADRIC_COST = 1e12;

/** 10-value symmetric quadric: a², ab, ac, ad, b², bc, bd, c², cd, d². */
type Quadric = Float64Array;

function emptyQuadric(): Quadric {
  return new Float64Array(10);
}

function addQuadric(target: Quadric, source: Quadric): void {
  for (let i = 0; i < 10; i += 1) target[i] += source[i];
}

function planeQuadric(nx: number, ny: number, nz: number, d: number, weight = 1): Quadric {
  const q = emptyQuadric();
  q[0] = weight * nx * nx;
  q[1] = weight * nx * ny;
  q[2] = weight * nx * nz;
  q[3] = weight * nx * d;
  q[4] = weight * ny * ny;
  q[5] = weight * ny * nz;
  q[6] = weight * ny * d;
  q[7] = weight * nz * nz;
  q[8] = weight * nz * d;
  q[9] = weight * d * d;
  return q;
}

/** vᵀQv for the 10-value upper triangle. */
function quadricError(q: Quadric, x: number, y: number, z: number): number {
  return (
    q[0] * x * x +
    2 * q[1] * x * y +
    2 * q[2] * x * z +
    2 * q[3] * x +
    q[4] * y * y +
    2 * q[5] * y * z +
    2 * q[6] * y +
    q[7] * z * z +
    2 * q[8] * z +
    q[9]
  );
}

/** Minimal binary min-heap of {cost, u, v} with lazy invalidation. */
class CollapseHeap {
  private readonly costs: number[] = [];
  private readonly us: number[] = [];
  private readonly vs: number[] = [];
  private readonly stamps: number[] = [];

  get size(): number {
    return this.costs.length;
  }

  push(cost: number, u: number, v: number, stamp: number): void {
    this.costs.push(cost);
    this.us.push(u);
    this.vs.push(v);
    this.stamps.push(stamp);
    let i = this.costs.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.costs[parent] <= this.costs[i]) break;
      this.swap(parent, i);
      i = parent;
    }
  }

  /** Returns null when empty; caller validates the entry's stamp. */
  pop(): { cost: number; u: number; v: number; stamp: number } | null {
    const n = this.costs.length;
    if (n === 0) return null;
    const top = { cost: this.costs[0], u: this.us[0], v: this.vs[0], stamp: this.stamps[0] };
    const last = n - 1;
    this.swap(0, last);
    this.costs.pop();
    this.us.pop();
    this.vs.pop();
    this.stamps.pop();
    let i = 0;
    const size = this.costs.length;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let smallest = i;
      if (l < size && this.costs[l] < this.costs[smallest]) smallest = l;
      if (r < size && this.costs[r] < this.costs[smallest]) smallest = r;
      if (smallest === i) break;
      this.swap(smallest, i);
      i = smallest;
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const c = this.costs[a];
    this.costs[a] = this.costs[b];
    this.costs[b] = c;
    const u = this.us[a];
    this.us[a] = this.us[b];
    this.us[b] = u;
    const v = this.vs[a];
    this.vs[a] = this.vs[b];
    this.vs[b] = v;
    const s = this.stamps[a];
    this.stamps[a] = this.stamps[b];
    this.stamps[b] = s;
  }
}

function triangleNormal(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): [number, number, number, number] | null {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return null;
  // d closes the plane through a: n·a + d = 0
  return [nx / len, ny / len, nz / len, -(nx * ax + ny * ay + nz * az) / len];
}

/**
 * Simplify an indexed triangle mesh.
 *
 * @param input      source mesh (positions + triangle indices)
 * @param targetRatio fraction of triangles to KEEP, 0 < ratio <= 1
 * @returns a new mesh; vertices are compacted, unused ones dropped
 */
export function simplifyMesh(input: MeshData, targetRatio: number, options: SimplifyOptions = {}): MeshData {
  const boundaryWeight = options.boundaryWeight ?? 1000;
  const maxCost = options.maxCost ?? 0;
  const srcPos = input.positions;
  const srcIdx = input.indices;
  const triCount = Math.floor(srcIdx.length / 3);
  const targetTris = Math.max(
    options.minTriangles ?? 1,
    Math.min(triCount, Math.round(triCount * Math.min(1, Math.max(0, targetRatio)))),
  );
  if (triCount === 0 || targetTris >= triCount) {
    return { positions: Float32Array.from(srcPos), indices: Uint32Array.from(srcIdx) };
  }

  const vertCount = Math.floor(srcPos.length / 3);
  const pos = new Float64Array(srcPos); // live positions; NaN marks a merged-away vertex
  const quadrics: Quadric[] = Array.from({ length: vertCount }, emptyQuadric);
  const faces: number[] = Array.from(srcIdx); // 3 per live triangle, -1 marks dead
  const vertFaces: Set<number>[] = Array.from({ length: vertCount }, () => new Set<number>());
  const version = new Uint32Array(vertCount);

  /** edge key for boundary detection */
  const edgeUse = new Map<number, number>();
  const edgeKey = (a: number, b: number): number => (a < b ? a * vertCount + b : b * vertCount + a);

  for (let t = 0; t < triCount; t += 1) {
    const a = faces[t * 3], b = faces[t * 3 + 1], c = faces[t * 3 + 2];
    vertFaces[a].add(t);
    vertFaces[b].add(t);
    vertFaces[c].add(t);
    const plane = triangleNormal(
      pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2],
      pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2],
      pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2],
    );
    if (!plane) continue; // degenerate source triangle contributes no constraint
    const q = planeQuadric(plane[0], plane[1], plane[2], plane[3]);
    addQuadric(quadrics[a], q);
    addQuadric(quadrics[b], q);
    addQuadric(quadrics[c], q);
    for (const [i, j] of [[a, b], [b, c], [c, a]] as const) {
      const k = edgeKey(i, j);
      edgeUse.set(k, (edgeUse.get(k) ?? 0) + 1);
    }
  }

  // Boundary edges: add a perpendicular plane per open edge so the rim is stiff.
  edgeUse.forEach((uses, key) => {
    if (uses !== 1) return;
    const a = Math.floor(key / vertCount);
    const b = key % vertCount;
    const plane = boundaryPlane(pos, faces, a, b);
    if (!plane) return;
    const q = planeQuadric(plane[0], plane[1], plane[2], plane[3], boundaryWeight);
    addQuadric(quadrics[a], q);
    addQuadric(quadrics[b], q);
  });

  const heap = new CollapseHeap();
  const pushEdge = (u: number, v: number): void => {
    const target = placement(pos, u, v, quadrics[u], quadrics[v]);
    if (!target) return;
    const cost =
      quadricError(quadrics[u], target[0], target[1], target[2]) +
      quadricError(quadrics[v], target[0], target[1], target[2]);
    if (!Number.isFinite(cost)) return;
    heap.push(cost, u, v, ((version[u] & 0xffff) << 16) | (version[v] & 0xffff));
  };

  for (let t = 0; t < triCount; t += 1) {
    const a = faces[t * 3], b = faces[t * 3 + 1], c = faces[t * 3 + 2];
    pushEdge(a, b);
    pushEdge(b, c);
    pushEdge(c, a);
  }

  let liveTris = triCount;
  const deadTris = new Set<number>();

  while (liveTris > targetTris) {
    const entry = heap.pop();
    if (!entry) break;
    const { u, v, cost } = entry;
    if (maxCost > 0 && cost > maxCost) continue;
    const stamp = ((version[u] & 0xffff) << 16) | (version[v] & 0xffff);
    if (entry.stamp !== stamp) continue; // stale: u or v moved since this was pushed
    if (Number.isNaN(pos[u * 3]) || Number.isNaN(pos[v * 3])) continue;

    const target = placement(pos, u, v, quadrics[u], quadrics[v]);
    if (!target) continue;

    // Validate: no face may flip or degenerate, and the merge must not create a
    // non-manifold "bowtie" (two faces sharing u and v after the collapse).
    const shared: number[] = [];
    vertFaces[u].forEach((f) => { if (vertFaces[v].has(f)) shared.push(f); });
    if (shared.length === 0) continue; // not an actual edge
    let bad = false;
    for (const f of shared) {
      const a = faces[f * 3], b = faces[f * 3 + 1], c = faces[f * 3 + 2];
      if ((a === u && b === v) || (b === u && c === v) || (c === u && a === v) ||
          (a === v && b === u) || (b === v && c === u) || (c === v && a === u)) {
        continue; // this one dies with the collapse
      }
      bad = true;
      break;
    }
    if (bad) continue;
    if (!facesSurviveCollapse(pos, faces, vertFaces, shared, u, v, target)) continue;

    // Perform the collapse: v merges into u at `target`.
    pos[u * 3] = target[0];
    pos[u * 3 + 1] = target[1];
    pos[u * 3 + 2] = target[2];
    pos[v * 3] = NaN;
    addQuadric(quadrics[u], quadrics[v]);
    version[u] += 1;
    version[v] += 1;

    for (const f of shared) {
      faces[f * 3] = -1;
      deadTris.add(f);
      liveTris -= 1;
      for (const k of [faces[f * 3], faces[f * 3 + 1], faces[f * 3 + 2]]) {
        // already -1 for the first slot; the others still reference live verts
        if (k >= 0) vertFaces[k]?.delete(f);
      }
    }
    vertFaces[v].forEach((f) => {
      for (let i = 0; i < 3; i += 1) if (faces[f * 3 + i] === v) faces[f * 3 + i] = u;
      vertFaces[u].add(f);
    });
    vertFaces[v].clear();

    // Re-cost everything touching the moved vertex.
    const neighbours = new Set<number>();
    vertFaces[u].forEach((f) => {
      for (let i = 0; i < 3; i += 1) {
        const k = faces[f * 3 + i];
        if (k >= 0 && k !== u) neighbours.add(k);
      }
    });
    neighbours.forEach((n) => pushEdge(u, n));
  }

  return compact(pos, faces, deadTris);
}

/**
 * Placement of the merged vertex. The quadric system gives the point that
 * minimises the squared distance to every incident plane; when the surface is
 * locally flat the system is singular and we fall back to the cheapest of the two
 * endpoints and the midpoint. Flat regions are exactly where heavy simplification
 * should happen, so a singular solve must not be treated as "skip this edge".
 */
function placement(
  pos: Float64Array,
  u: number,
  v: number,
  qu: Quadric,
  qv: Quadric,
): [number, number, number] | null {
  const q = emptyQuadric();
  addQuadric(q, qu);
  addQuadric(q, qv);
  // A = [[q0,q1,q2],[q1,q4,q5],[q2,q5,q7]], b = [-q3,-q6,-q8]
  const det =
    q[0] * (q[4] * q[7] - q[5] * q[5]) -
    q[1] * (q[1] * q[7] - q[5] * q[2]) +
    q[2] * (q[1] * q[5] - q[4] * q[2]);
  const robust = qu[0] + qu[4] + qu[7] + qv[0] + qv[4] + qv[7];
  if (Math.abs(det) > 1e-12 * Math.max(1, robust * robust)) {
    const inv = 1 / det;
    const bx = -q[3], by = -q[6], bz = -q[8];
    const x = inv * ((q[4] * q[7] - q[5] * q[5]) * bx + (q[2] * q[5] - q[1] * q[7]) * by + (q[1] * q[5] - q[2] * q[4]) * bz);
    const y = inv * ((q[2] * q[5] - q[1] * q[7]) * bx + (q[0] * q[7] - q[2] * q[2]) * by + (q[1] * q[2] - q[0] * q[5]) * bz);
    const z = inv * ((q[1] * q[5] - q[2] * q[4]) * bx + (q[1] * q[2] - q[0] * q[5]) * by + (q[0] * q[4] - q[1] * q[1]) * bz);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  const ax = pos[u * 3], ay = pos[u * 3 + 1], az = pos[u * 3 + 2];
  const bx2 = pos[v * 3], by2 = pos[v * 3 + 1], bz2 = pos[v * 3 + 2];
  if (Number.isNaN(ax) || Number.isNaN(bx2)) return null;
  const candidates: Array<[number, number, number]> = [
    [ax, ay, az],
    [bx2, by2, bz2],
    [(ax + bx2) / 2, (ay + by2) / 2, (az + bz2) / 2],
  ];
  let best = candidates[0];
  let bestCost = Infinity;
  for (const candidate of candidates) {
    const cost =
      quadricError(q, candidate[0], candidate[1], candidate[2]);
    if (cost < bestCost) {
      bestCost = cost;
      best = candidate;
    }
  }
  return best;
}

function boundaryPlane(pos: Float64Array, faces: number[], a: number, b: number): [number, number, number, number] | null {
  // Plane through the boundary edge, perpendicular to the adjacent face.
  const adj = faces.findIndex((value, index) => index % 3 === 0 && (faces[index] === a || faces[index + 1] === a || faces[index + 2] === a) &&
    (faces[index] === b || faces[index + 1] === b || faces[index + 2] === b));
  if (adj <= 0) return null;
  const face = adj / 3;
  const tri = [faces[face * 3], faces[face * 3 + 1], faces[face * 3 + 2]];
  if (tri.includes(-1)) return null;
  const n = triangleNormal(
    pos[tri[0] * 3], pos[tri[0] * 3 + 1], pos[tri[0] * 3 + 2],
    pos[tri[1] * 3], pos[tri[1] * 3 + 1], pos[tri[1] * 3 + 2],
    pos[tri[2] * 3], pos[tri[2] * 3 + 1], pos[tri[2] * 3 + 2],
  );
  if (!n) return null;
  const ex = pos[b * 3] - pos[a * 3];
  const ey = pos[b * 3 + 1] - pos[a * 3 + 1];
  const ez = pos[b * 3 + 2] - pos[a * 3 + 2];
  // edge × faceNormal gives a plane containing the edge and normal to the face
  const px = ey * n[2] - ez * n[1];
  const py = ez * n[0] - ex * n[2];
  const pz = ex * n[1] - ey * n[0];
  const len = Math.hypot(px, py, pz);
  if (len < 1e-12) return null;
  const nx = px / len, ny = py / len, nz = pz / len;
  return [nx, ny, nz, -(nx * pos[a * 3] + ny * pos[a * 3 + 1] + nz * pos[a * 3 + 2])];
}

function facesSurviveCollapse(
  pos: Float64Array,
  faces: number[],
  vertFaces: Set<number>[],
  shared: number[],
  u: number,
  v: number,
  target: [number, number, number],
): boolean {
  const dying = new Set(shared);
  for (const f of vertFaces[u]) {
    if (dying.has(f)) continue;
    const tri = [faces[f * 3], faces[f * 3 + 1], faces[f * 3 + 2]];
    if (tri.includes(-1)) continue;
    const mapped = tri.map((k) => (k === v ? u : k));
    if (mapped[0] === mapped[1] || mapped[1] === mapped[2] || mapped[2] === mapped[0]) return false;
    const before = triangleNormal(
      pos[tri[0] * 3], pos[tri[0] * 3 + 1], pos[tri[0] * 3 + 2],
      pos[tri[1] * 3], pos[tri[1] * 3 + 1], pos[tri[1] * 3 + 2],
      pos[tri[2] * 3], pos[tri[2] * 3 + 1], pos[tri[2] * 3 + 2],
    );
    const coords = mapped.map((k) => (k === u ? target : [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]]));
    const after = triangleNormal(
      coords[0][0], coords[0][1], coords[0][2],
      coords[1][0], coords[1][1], coords[1][2],
      coords[2][0], coords[2][1], coords[2][2],
    );
    if (!before || !after) return false;
    if (before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0.2) return false;
  }
  return true;
}

function compact(pos: Float64Array, faces: number[], deadTris: Set<number>): MeshData {
  const remap = new Map<number, number>();
  const out: number[] = [];
  const indices: number[] = [];
  for (let t = 0; t < faces.length / 3; t += 1) {
    if (deadTris.has(t)) continue;
    const tri = [faces[t * 3], faces[t * 3 + 1], faces[t * 3 + 2]];
    if (tri.some((k) => k < 0 || Number.isNaN(pos[k * 3]))) continue;
    for (const k of tri) {
      let mapped = remap.get(k);
      if (mapped === undefined) {
        mapped = out.length / 3;
        remap.set(k, mapped);
        out.push(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
      }
      indices.push(mapped);
    }
  }
  return { positions: Float32Array.from(out), indices: Uint32Array.from(indices) };
}

export interface LodChainOptions extends SimplifyOptions {
  /** Ratios to generate, nearest first. 1 means the source itself. */
  ratios?: number[];
}

export interface LodLevel {
  ratio: number;
  triangles: number;
  mesh: MeshData;
}

/**
 * Builds a full LOD chain from a source mesh. Ratios are clamped to decreasing
 * order and 1 is always level 0 so the near view is the authored mesh, not a
 * simplification of it.
 */
export function buildLodChain(input: MeshData, options: LodChainOptions = {}): LodLevel[] {
  const ratios = (options.ratios ?? [1, 0.5, 0.2, 0.05])
    .filter((r) => r > 0 && r <= 1)
    .sort((a, b) => b - a);
  const levels: LodLevel[] = [];
  let previous = Infinity;
  for (const ratio of ratios) {
    const mesh = simplifyMesh(input, ratio, options);
    const tris = Math.floor(mesh.indices.length / 3);
    if (tris === 0 || tris >= previous) continue; // no progress: drop the level
    previous = tris;
    levels.push({ ratio, triangles: tris, mesh });
  }
  return levels;
}
