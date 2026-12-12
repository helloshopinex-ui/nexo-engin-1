/**
 * Terrain / texture generation worker.
 *
 * Heavy procedural work (heightmap synthesis, erosion passes, vertex normal
 * computation) runs off the main thread so sculpting and generation never block
 * the render loop.
 */
import { fbm } from '../engine/math';

export interface TerrainJob {
  type: 'terrain';
  id: string;
  size: number;
  subdivisions: number;
  seed: number;
  octaves: number;
  amplitude: number;
  ridged: boolean;
  erosion: number;
}

export interface NormalJob {
  type: 'normals';
  id: string;
  positions: Float32Array;
  indices: Uint32Array;
}

export type WorkerJob = TerrainJob | NormalJob;

export type WorkerResult =
  | { type: 'terrain'; id: string; heights: number[]; ms: number }
  | { type: 'normals'; id: string; normals: Float32Array; ms: number };

let cancelled = new Set<string>();

self.onmessage = (event: MessageEvent<{ job: WorkerJob } | { cancel: string }>) => {
  const data = event.data;
  if ('cancel' in data) {
    cancelled.add(data.cancel);
    return;
  }
  const job = data.job;
  const started = performance.now();

  if (job.type === 'terrain') {
    const n = job.subdivisions + 1;
    const heights = new Array<number>(n * n);
    const seedX = (job.seed % 97) * 13.37;
    const seedY = ((job.seed * 7) % 89) * 7.11;

    for (let z = 0; z < n; z++) {
      if (cancelled.has(job.id)) return;
      for (let x = 0; x < n; x++) {
        const u = x / n;
        const v = z / n;
        let h = fbm(u * 4 + seedX, v * 4 + seedY, job.octaves);
        if (job.ridged) {
          const r = 1 - Math.abs(fbm(u * 2.2 + seedX, v * 2.2 + seedY, 3) * 2 - 1);
          h = h * 0.6 + r * r * 0.5;
        }
        heights[z * n + x] = h * job.amplitude;
      }
    }

    // Thermal erosion approximation: repeated local averaging of steep slopes.
    if (job.erosion > 0) {
      const passes = Math.min(6, Math.round(job.erosion * 6));
      let copy = heights.slice();
      for (let p = 0; p < passes; p++) {
        for (let z = 1; z < n - 1; z++) {
          for (let x = 1; x < n - 1; x++) {
            const i = z * n + x;
            const avg =
              (copy[i] + copy[i - 1] + copy[i + 1] + copy[i - n] + copy[i + n]) / 5;
            heights[i] = copy[i] * (1 - job.erosion * 0.5) + avg * (job.erosion * 0.5);
          }
        }
        copy = heights.slice();
      }
    }

    const result: WorkerResult = {
      type: 'terrain',
      id: job.id,
      heights: Array.from(heights, (h) => Math.min(1, Math.max(0, h))),
      ms: performance.now() - started,
    };
    (self as unknown as Worker).postMessage(result);
    return;
  }

  if (job.type === 'normals') {
    const { positions, indices } = job;
    const normals = new Float32Array(positions.length);
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3;
      const b = indices[i + 1] * 3;
      const c = indices[i + 2] * 3;
      const ax = positions[b] - positions[a];
      const ay = positions[b + 1] - positions[a + 1];
      const az = positions[b + 2] - positions[a + 2];
      const bx = positions[c] - positions[a];
      const by = positions[c + 1] - positions[a + 1];
      const bz = positions[c + 2] - positions[a + 2];
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      for (const idx of [a, b, c]) {
        normals[idx] += nx;
        normals[idx + 1] += ny;
        normals[idx + 2] += nz;
      }
    }
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    }
    const result: WorkerResult = { type: 'normals', id: job.id, normals, ms: performance.now() - started };
    (self as unknown as Worker).postMessage(result);
  }
};
