import { describe, expect, it } from 'vitest';
import { buildLodChain, simplifyMesh, type MeshData } from '../engine/optimise/simplify';

/** A unit sphere as an indexed mesh — curved everywhere, so it is a fair test. */
function sphere(rings = 16, segments = 24): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rings; r += 1) {
    const phi = (r / rings) * Math.PI;
    for (let s = 0; s < segments; s += 1) {
      const theta = (s / segments) * Math.PI * 2;
      positions.push(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      );
    }
  }
  const at = (r: number, s: number): number => r * segments + (s % segments);
  for (let r = 0; r < rings; r += 1) {
    for (let s = 0; s < segments; s += 1) {
      const a = at(r, s), b = at(r + 1, s), c = at(r + 1, s + 1), d = at(r, s + 1);
      indices.push(a, b, d, b, c, d);
    }
  }
  return { positions, indices };
}

/** A closed box: every edge is a real feature edge, the classic "must not melt" case. */
function box(): MeshData {
  const v = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5],
    [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5],
  ];
  const f = [
    [0, 2, 1], [0, 3, 2], // -z
    [4, 5, 6], [4, 6, 7], // +z
    [0, 1, 5], [0, 5, 4], // -y
    [3, 6, 2], [3, 7, 6], // +y
    [0, 4, 7], [0, 7, 3], // -x
    [1, 2, 6], [1, 6, 5], // +x
  ];
  return { positions: v.flat(), indices: f.flat() };
}

function triCount(mesh: MeshData): number {
  return Math.floor(mesh.indices.length / 3);
}

/**
 * Exact error for a unit sphere: the radial deviation |‖p‖ - 1|. Measuring
 * vertex-to-nearest-vertex instead would conflate "the coarse mesh is sparse"
 * with "the coarse mesh is wrong", so the latter is what the test checks.
 */
function maxRadialError(sphere: MeshData): number {
  let worst = 0;
  for (let i = 0; i < sphere.positions.length; i += 3) {
    const r = Math.hypot(sphere.positions[i], sphere.positions[i + 1], sphere.positions[i + 2]);
    worst = Math.max(worst, Math.abs(r - 1));
  }
  return worst;
}

function bounds(mesh: MeshData): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    for (let a = 0; a < 3; a += 1) {
      min[a] = Math.min(min[a], mesh.positions[i + a]);
      max[a] = Math.max(max[a], mesh.positions[i + a]);
    }
  }
  return { min, max };
}

describe('simplifyMesh — quadric error metric decimation', () => {
  it('actually removes triangles down to the requested ratio', () => {
    const source = sphere(16, 24);
    expect(triCount(source)).toBe(768);
    const half = simplifyMesh(source, 0.5);
    expect(triCount(half)).toBeLessThanOrEqual(390);
    expect(triCount(half)).toBeGreaterThan(300);
    const tiny = simplifyMesh(source, 0.1);
    expect(triCount(tiny)).toBeLessThanOrEqual(80);
    expect(triCount(tiny)).toBeGreaterThan(20);
  });

  it('keeps the shape: a 10x simpler sphere still sits on the original surface', () => {
    const source = sphere(16, 24);
    const coarse = simplifyMesh(source, 0.1);
    // Every coarse vertex must stay within 6% of the unit radius: the mesh is not
    // collapsing toward the centre nor ballooning outward.
    expect(maxRadialError(coarse)).toBeLessThan(0.06);
    // And it is genuinely coarse — this is not passing by doing nothing.
    expect(triCount(coarse)).toBeLessThan(triCount(source) * 0.12);
  });

  it('preserves the bounding box of a closed cube (feature edges survive)', () => {
    // Heavily tessellated box so there is something to simplify.
    const n = 8;
    const positions: number[] = [];
    const indices: number[] = [];
    const faces: Array<[number[], number[], number[]]> = [];
    const axes: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (const axis of axes) {
      for (const sign of [-1, 1]) {
        const [i0, i1] = [0, 1, 2].filter((k) => k !== axes.indexOf(axis));
        const base = positions.length / 3;
        for (let a = 0; a <= n; a += 1) {
          for (let b = 0; b <= n; b += 1) {
            const p = [0, 0, 0];
            p[axes.indexOf(axis)] = sign * 0.5;
            p[i0] = a / n - 0.5;
            p[i1] = b / n - 0.5;
            positions.push(...p);
          }
        }
        for (let a = 0; a < n; a += 1) {
          for (let b = 0; b < n; b += 1) {
            const q = base + a * (n + 1) + b;
            const r = q + n + 1;
            if (sign > 0) indices.push(q, r, q + 1, r, r + 1, q + 1);
            else indices.push(q, q + 1, r, r, q + 1, r + 1);
          }
        }
        void faces;
      }
    }
    const cube: MeshData = { positions, indices };
    const coarse = simplifyMesh(cube, 0.2);
    expect(triCount(coarse)).toBeLessThan(triCount(cube));
    const before = bounds(cube);
    const after = bounds(coarse);
    // The hull must not shrink or grow: no corner is rounded off.
    for (let a = 0; a < 3; a += 1) {
      expect(Math.abs(after.min[a] - before.min[a])).toBeLessThan(0.02);
      expect(Math.abs(after.max[a] - before.max[a])).toBeLessThan(0.02);
    }
  });

  it('leaves the mesh untouched when no simplification is requested', () => {
    const source = box();
    const same = simplifyMesh(source, 1);
    expect(triCount(same)).toBe(triCount(source));
    expect(Array.from(same.indices)).toEqual(Array.from(source.indices as number[]));
  });

  it('never produces degenerate triangles, out-of-range indices or NaN vertices', () => {
    const source = sphere(12, 16);
    for (const ratio of [0.7, 0.4, 0.15, 0.05, 0.01]) {
      const out = simplifyMesh(source, ratio);
      const verts = out.positions.length / 3;
      for (let i = 0; i < out.positions.length; i += 1) {
        expect(Number.isFinite(out.positions[i])).toBe(true);
      }
      for (let t = 0; t < out.indices.length; t += 3) {
        const [a, b, c] = [out.indices[t], out.indices[t + 1], out.indices[t + 2]];
        expect(a).toBeLessThan(verts);
        expect(b).toBeLessThan(verts);
        expect(c).toBeLessThan(verts);
        expect(a === b || b === c || a === c).toBe(false);
      }
    }
  });

  it('compacts the vertex buffer — no orphaned vertices are carried into the GPU', () => {
    const source = sphere(10, 12);
    const out = simplifyMesh(source, 0.3);
    const vertices = out.positions.length / 3;
    const used = new Set(Array.from(out.indices));
    expect(used.size).toBe(vertices);
  });

  it('is monotonic: a smaller ratio never yields more triangles', () => {
    const source = sphere(14, 20);
    let previous = Infinity;
    for (const ratio of [0.8, 0.5, 0.25, 0.1, 0.03]) {
      const tris = triCount(simplifyMesh(source, ratio));
      expect(tris).toBeLessThanOrEqual(previous);
      previous = tris;
    }
  });

  it('builds an LOD chain with strictly decreasing triangle counts', () => {
    const source = sphere(16, 24);
    const chain = buildLodChain(source, { ratios: [1, 0.5, 0.2, 0.05] });
    expect(chain).toHaveLength(4);
    expect(chain[0].ratio).toBe(1);
    expect(chain[0].triangles).toBe(triCount(source));
    for (let i = 1; i < chain.length; i += 1) {
      expect(chain[i].triangles).toBeLessThan(chain[i - 1].triangles);
    }
    // The whole point: level 3 costs a fraction of level 0.
    expect(chain[3].triangles).toBeLessThan(chain[0].triangles * 0.12);
  });

  it('finishes a realistic mesh fast enough to run at load time', () => {
    const source = sphere(32, 48); // 3072 triangles
    const started = performance.now();
    const out = simplifyMesh(source, 0.25);
    const elapsed = performance.now() - started;
    expect(triCount(out)).toBeLessThan(triCount(source) * 0.3);
    // Budget: < 400 ms in the browser for a 3k mesh; the test machine is slower
    // than a desktop GPU-class CPU, so allow headroom but catch accidental O(n³).
    expect(elapsed).toBeLessThan(4000);
  });
});
