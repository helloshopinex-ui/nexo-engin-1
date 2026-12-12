/**
 * Procedural geometry — TypeScript mirror of `native/geometry.cpp`.
 *
 * The C++ file is the definition. This mirror exists because the build machine
 * has no Emscripten toolchain; the rules (noise, subdivision counts, winding,
 * normals, vertex counts) are copied one-for-one and `qa/checkGeometry.mjs`
 * compiles this file and asserts it matches the native binary's vertex counts,
 * bounds and checksum for every kind. If the two drift, the QA suite fails.
 *
 * When a WASM toolchain is available, this module is replaced by the compiled
 * `nexo::buildGeometry` and the app ships the C++ output directly.
 */
export interface GeometryData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /**
   * Index count at which the second material starts (bark → foliage).
   * 0 means the mesh has a single material.
   */
  partSplit: number;
}

export type GeometryKind = 'terrain' | 'tree' | 'rock' | 'bush' | 'house';
export const GEOMETRY_KINDS: GeometryKind[] = ['terrain', 'tree', 'rock', 'bush', 'house'];

const PI = Math.PI;

/** A 32-bit LCG matching `nexo::Lcg` exactly (uint32 wrap, >>8 scaling). */
function lcg(seed: number) {
  let s = (seed || 1) >>> 0;
  return {
    next: () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0),
    unit: () => (((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 8) / 16777216),
    signedUnit() {
      return this.unit() * 2 - 1;
    },
  };
}

class Mesh {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];
  partSplit = 0;

  /** Marks the end of the first material part (trunk / walls / rock). */
  markPart() {
    if (this.partSplit === 0) this.partSplit = this.indices.length;
  }

  addVertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number {
    this.positions.push(x, y, z);
    this.normals.push(nx, ny, nz);
    this.uvs.push(u, v);
    return this.positions.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) {
    this.indices.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
  finish(): GeometryData {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      indices: new Uint32Array(this.indices),
      partSplit: this.partSplit,
    };
  }
}

function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed >>> 0, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h & 0xffffff) / 16777215;
}

const smoothT = (t: number) => t * t * (3 - 2 * t);

function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const tx = smoothT(x - xi);
  const ty = smoothT(y - yi);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * tx + ((c + (d - c) * tx) - (a + (b - a) * tx)) * ty;
}

function fbm(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, y * freq, (seed + i * 7919) >>> 0) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

// --- generators (same maths as native/geometry.cpp) --------------------------

function buildTerrain(m: Mesh, segments: number, radius: number, height: number, seed: number) {
  const rings = Math.max(2, Math.floor(segments / 2));
  const cols = Math.max(8, segments);
  const centre = m.addVertex(0, 0, 0, 0, 1, 0, 0.5, 0.5);
  let firstRing: number[] = [];
  for (let r = 1; r <= rings; r++) {
    const t = r / rings;
    const flat = t < 0.3 ? 0 : (t - 0.3) / 0.7;
    const ring: number[] = [];
    for (let c = 0; c < cols; c++) {
      const a = (c / cols) * 2 * PI;
      const x = Math.cos(a) * radius * t;
      const z = Math.sin(a) * radius * t;
      const n = fbm(x * 0.06 + 11, z * 0.06 + 7, seed);
      const y = (n - 0.5) * 2 * height * flat;
      const e = 0.5;
      const hx = ((fbm((x + e) * 0.06 + 11, z * 0.06 + 7, seed) - fbm((x - e) * 0.06 + 11, z * 0.06 + 7, seed)) * height * flat) / e;
      const hz = ((fbm(x * 0.06 + 11, (z + e) * 0.06 + 7, seed) - fbm(x * 0.06 + 11, (z - e) * 0.06 + 7, seed)) * height * flat) / e;
      let nx = -hx;
      let ny = 1;
      let nz = -hz;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= len;
      ny /= len;
      nz /= len;
      ring.push(m.addVertex(x, y, z, nx, ny, nz, c / cols, t));
    }
    for (let c = 0; c < cols; c++) {
      const a = ring[c];
      const b = ring[(c + 1) % cols];
      if (r === 1) m.tri(centre, a, b);
      else m.quad(firstRing[c], a, b, firstRing[(c + 1) % cols]);
    }
    firstRing = ring;
  }
}

function buildTree(m: Mesh, detail: number, height: number, seed: number) {
  const sides = detail >= 2 ? 12 : detail >= 1 ? 8 : 6;
  const rings = 4 + detail * 2;
  const rng = lcg(seed);
  let prevRing: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const y = height * 0.62 * t;
    const taper = 0.16 * height * (1 - 0.72 * t);
    const bendX = Math.sin(t * 2.4) * 0.18 * height * 0.3;
    const bendZ = Math.cos(t * 1.7) * 0.12 * height * 0.3;
    const ring: number[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * 2 * PI;
      const wobble = 1 + (valueNoise(t * 6, s * 1.7, seed) - 0.5) * 0.35;
      const x = bendX + Math.cos(a) * taper * wobble;
      const z = bendZ + Math.sin(a) * taper * wobble;
      // Normalise: (cos, 0.15, sin) is not unit length.
      let nx = Math.cos(a);
      const ny = 0.15;
      let nz = Math.sin(a);
      const nlen = Math.hypot(nx, ny, nz);
      nx /= nlen;
      nz /= nlen;
      ring.push(m.addVertex(x, y, z, nx, ny / nlen, nz, s / sides, t));
    }
    for (let s = 0; s < sides; s++) {
      const a = ring[s];
      const b = ring[(s + 1) % sides];
      if (r > 0) m.quad(prevRing[s], a, b, prevRing[(s + 1) % sides]);
    }
    prevRing = ring;
  }
  // Bark above, foliage below (see partSplit).
  m.markPart();
  const clumps = 3 + detail * 2;
  for (let i = 0; i < clumps; i++) {
    const a = rng.unit() * 2 * PI;
    const rad = height * (0.12 + rng.unit() * 0.2);
    const cx = Math.cos(a) * rad;
    const cz = Math.sin(a) * rad;
    const cy = height * (0.62 + rng.unit() * 0.3);
    const size = height * (0.16 + rng.unit() * 0.14);
    const seg = 8;
    const top = m.addVertex(cx, cy + size * 0.75, cz, 0, 1, 0, 0.5, 1);
    const ring: number[] = [];
    for (let s = 0; s < seg; s++) {
      const sa = (s / seg) * 2 * PI;
      const px = cx + Math.cos(sa) * size;
      const pz = cz + Math.sin(sa) * size;
      const py = cy + (valueNoise(sa, i * 3.1, seed) - 0.5) * size * 0.35;
      // Canopy normals need normalising too (0.6 is not part of a unit vector).
      let cnx = Math.cos(sa);
      const cny = 0.6;
      let cnz = Math.sin(sa);
      const clen = Math.hypot(cnx, cny, cnz);
      cnx /= clen;
      cnz /= clen;
      ring.push(m.addVertex(px, py, pz, cnx, cny / clen, cnz, s / seg, 0.5));
    }
    for (let s = 0; s < seg; s++) {
      m.tri(top, ring[s], ring[(s + 1) % seg]);
      // Underside, per sector: a dome with an open bottom is a lampshade —
      // seen from below (which is where a camera at eye height sees a canopy) it
      // shows nothing but back faces. Each sector gets its own skirt to close it.
      const bottom = m.addVertex(cx, cy - size * 0.55, cz, 0, -1, 0, 0.5, 0);
      m.tri(bottom, ring[(s + 1) % seg], ring[s]);
    }
  }
}

function buildRock(m: Mesh, detail: number, radius: number, seed: number) {
  const t = (1 + Math.sqrt(5)) / 2;
  const base: number[] = [
    -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0,
    0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t,
    t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1,
  ];
  for (let i = 0; i < base.length; i += 3) {
    const len = Math.hypot(base[i], base[i + 1], base[i + 2]);
    base[i] /= len;
    base[i + 1] /= len;
    base[i + 2] /= len;
  }
  let faces = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ];
  for (let d = 0; d < detail; d++) {
    const next: number[] = [];
    for (let f = 0; f + 2 < faces.length; f += 3) {
      const a = faces[f];
      const b = faces[f + 1];
      const c = faces[f + 2];
      const midpoint = (i: number, j: number) => {
        const mx = (base[i * 3] + base[j * 3]) * 0.5;
        const my = (base[i * 3 + 1] + base[j * 3 + 1]) * 0.5;
        const mz = (base[i * 3 + 2] + base[j * 3 + 2]) * 0.5;
        const len = Math.hypot(mx, my, mz);
        base.push(mx / len, my / len, mz / len);
        return base.length / 3 - 1;
      };
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    faces = next;
  }
  const displaced = (i: number): [number, number, number] => {
    const x = base[i * 3];
    const y = base[i * 3 + 1];
    const z = base[i * 3 + 2];
    const n = fbm(x * 2.3 + 3.1, z * 2.3 + y * 1.7, seed, 3);
    const r = radius * (0.82 + n * 0.36);
    return [x * r, y * r * 0.72, z * r];
  };
  for (let f = 0; f + 2 < faces.length; f += 3) {
    const va = displaced(faces[f]);
    const vb = displaced(faces[f + 1]);
    const vc = displaced(faces[f + 2]);
    const ux = vb[0] - va[0];
    const uy = vb[1] - va[1];
    const uz = vb[2] - va[2];
    const vx = vc[0] - va[0];
    const vy = vc[1] - va[1];
    const vz = vc[2] - va[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 1e-6) {
      nx /= len;
      ny /= len;
      nz /= len;
    }
    const i0 = m.addVertex(va[0], va[1], va[2], nx, ny, nz, 0, 0);
    const i1 = m.addVertex(vb[0], vb[1], vb[2], nx, ny, nz, 1, 0);
    const i2 = m.addVertex(vc[0], vc[1], vc[2], nx, ny, nz, 0, 1);
    m.tri(i0, i1, i2);
  }
}

function buildBush(m: Mesh, detail: number, size: number, seed: number) {
  const clumps = 2 + detail * 2;
  const rng = lcg(seed);
  for (let i = 0; i < clumps; i++) {
    const a = rng.unit() * 2 * PI;
    const rad = size * 0.35 * rng.unit();
    const cx = Math.cos(a) * rad;
    const cz = Math.sin(a) * rad;
    const s = size * (0.4 + rng.unit() * 0.35);
    const cy = s * 0.85 + size * 0.1;
    const seg = 7;
    const rings: number[] = [];
    for (let lat = 0; lat < 4; lat++) {
      const phi = (lat / 3) * PI;
      const y = cy + Math.cos(phi) * s * 0.8;
      const rr = Math.sin(phi) * s;
      for (let k = 0; k < seg; k++) {
        const sa = (k / seg) * 2 * PI;
        const px = cx + Math.cos(sa) * rr;
        const pz = cz + Math.sin(sa) * rr;
        const py = y + (valueNoise(px * 3, pz * 3, seed) - 0.5) * s * 0.18;
        let bnx = Math.cos(sa) * 0.6;
        const bny = 0.8;
        let bnz = Math.sin(sa) * 0.6;
        const blen = Math.hypot(bnx, bny, bnz);
        bnx /= blen;
        bnz /= blen;
        const idx = m.addVertex(px, py, pz, bnx, bny / blen, bnz, k / seg, lat / 3);
        if (k === 0) rings[lat] = idx;
      }
    }
    for (let lat = 0; lat < 3; lat++) {
      for (let k = 0; k < seg; k++) {
        m.quad(
          rings[lat] + k,
          rings[lat] + ((k + 1) % seg),
          rings[lat + 1] + ((k + 1) % seg),
          rings[lat + 1] + k,
        );
      }
    }
  }
}

function buildHouse(m: Mesh, width: number, depth: number, height: number) {
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const roof = height * 0.55;
  const y0 = 0;
  const y1 = height;
  const walls: { n: [number, number, number]; p: [number, number, number][] }[] = [
    { n: [0, 0, 1], p: [[-hw, y0, hd], [hw, y0, hd], [hw, y1, hd], [-hw, y1, hd]] },
    { n: [0, 0, -1], p: [[hw, y0, -hd], [-hw, y0, -hd], [-hw, y1, -hd], [hw, y1, -hd]] },
    { n: [1, 0, 0], p: [[hw, y0, hd], [hw, y0, -hd], [hw, y1, -hd], [hw, y1, hd]] },
    { n: [-1, 0, 0], p: [[-hw, y0, -hd], [-hw, y0, hd], [-hw, y1, hd], [-hw, y1, -hd]] },
  ];
  for (const f of walls) {
    const a = m.addVertex(...f.p[0], ...f.n, 0, 0);
    const b = m.addVertex(...f.p[1], ...f.n, 1, 0);
    const c = m.addVertex(...f.p[2], ...f.n, 1, 1);
    const d = m.addVertex(...f.p[3], ...f.n, 0, 1);
    m.quad(a, b, c, d);
  }
  const ridgeY = y1 + roof;
  const r0 = m.addVertex(-hw, y1, hd, 0, 1, 0, 0, 0);
  const r1 = m.addVertex(0, ridgeY, hd, 0, 1, 0, 0.5, 0);
  const r2 = m.addVertex(0, ridgeY, -hd, 0, 1, 0, 0.5, 1);
  const r3 = m.addVertex(-hw, y1, -hd, 0, 1, 0, 0, 1);
  const r4 = m.addVertex(hw, y1, hd, 0, 1, 0, 1, 0);
  const r5 = m.addVertex(hw, y1, -hd, 0, 1, 0, 1, 1);
  m.quad(r0, r1, r2, r3);
  m.quad(r4, r5, r2, r1);
  const g0 = m.addVertex(-hw, y1, hd, 0, 0, 1, 0, 0);
  const g1 = m.addVertex(hw, y1, hd, 0, 0, 1, 1, 0);
  const g2 = m.addVertex(0, ridgeY, hd, 0, 0, 1, 0.5, 1);
  m.tri(g0, g1, g2);
  const g3 = m.addVertex(hw, y1, -hd, 0, 0, -1, 0, 0);
  const g4 = m.addVertex(-hw, y1, -hd, 0, 0, -1, 1, 0);
  const g5 = m.addVertex(0, ridgeY, -hd, 0, 0, -1, 0.5, 1);
  m.tri(g3, g4, g5);
  const dw = width * 0.16;
  const dh = height * 0.62;
  const inset = 0.06;
  const d0 = m.addVertex(-dw, 0.02, hd - inset, 0, 0, 1, 0, 0);
  const d1 = m.addVertex(dw, 0.02, hd - inset, 0, 0, 1, 1, 0);
  const d2 = m.addVertex(dw, dh, hd - inset, 0, 0, 1, 1, 1);
  const d3 = m.addVertex(-dw, dh, hd - inset, 0, 0, 1, 0, 1);
  m.quad(d0, d1, d2, d3);
}

export interface GeometryOptions {
  /** 0 = coarse, 1 = default, 2 = fine. */
  detail?: number;
  /** Primary size: radius for terrain/rock/bush, height for tree, width for house. */
  size?: number;
  /** Terrain height / house depth. */
  height?: number;
  /** House depth. */
  depth?: number;
  seed?: number;
}

export function buildGeometry(kind: GeometryKind, opts: GeometryOptions = {}): GeometryData {
  const detail = opts.detail ?? 1;
  const seed = opts.seed ?? 12345;
  const size = opts.size && opts.size > 0 ? opts.size : 0;
  const height = opts.height && opts.height > 0 ? opts.height : 0;
  const depth = opts.depth && opts.depth > 0 ? opts.depth : 0;
  const m = new Mesh();
  switch (kind) {
    case 'terrain':
      buildTerrain(m, detail > 0 ? detail : 32, size || 60, height || 6, seed);
      break;
    case 'tree':
      buildTree(m, detail, size || 4, seed);
      break;
    case 'rock':
      buildRock(m, detail, size || 1, seed);
      break;
    case 'bush':
      buildBush(m, detail, size || 1, seed);
      break;
    case 'house':
      buildHouse(m, size || 6, height || 5, depth || 3.4);
      break;
  }
  return m.finish();
}

/** Structural summary — identical to what `native/bin/geoc` prints. */
export function summariseGeometry(kind: GeometryKind, opts: GeometryOptions = {}) {
  const data = buildGeometry(kind, opts);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let checksum = 0;
  for (let i = 0; i < data.positions.length; i += 3) {
    const x = data.positions[i];
    const y = data.positions[i + 1];
    const z = data.positions[i + 2];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    checksum += x + y * 2 + z * 3;
  }
  return {
    kind,
    vertices: data.positions.length / 3,
    triangles: data.indices.length / 3,
    bounds: [[minX, minY, minZ], [maxX, maxY, maxZ]] as [[number, number, number], [number, number, number]],
    checksum,
    data,
  };
}
