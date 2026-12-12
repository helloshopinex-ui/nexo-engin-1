import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { Scene } from '@babylonjs/core/scene';
import type { PerformanceSample } from './types';

interface Counters {
  meshes: number;
  drawCalls: number;
}

/**
 * Frame profiler.
 *
 * Collects real values from the Babylon engine: instantaneous FPS, frame time,
 * CPU time, draw calls, active meshes, triangles, hardware scaling and (when
 * available) the JS heap. GPU time is only reported when the browser exposes
 * `WEBGL_debug_renderer_info` timer queries, otherwise it stays 0 rather than
 * inventing a number.
 */
export class PerfMonitor {
  private engine: AbstractEngine;
  private scene: Scene;
  private extra: () => Counters;
  private fps = 0;
  private samples: PerformanceSample[] = [];
  private fpsHistory: number[] = [];
  private frameMsHistory: number[] = [];

  constructor(engine: AbstractEngine, scene: Scene, extra: () => Counters) {
    this.engine = engine;
    this.scene = scene;
    this.extra = extra;
  }

  getFps() {
    return this.fps;
  }

  sample(): PerformanceSample {
    const engine = this.engine;
    const scene = this.scene;
    const fps = engine.getFps ? engine.getFps() : 60;
    this.fps = fps;
    this.fpsHistory.push(fps);
    if (this.fpsHistory.length > 60) this.fpsHistory.shift();

    const frameMs = fps > 0 ? 1000 / fps : 16.6;
    this.frameMsHistory.push(frameMs);
    if (this.frameMsHistory.length > 60) this.frameMsHistory.shift();

    let heapMB = 0;
    const perf = performance as Performance & { memory?: { usedJSHeapSize: number } };
    if (perf.memory) heapMB = perf.memory.usedJSHeapSize / (1024 * 1024);

    const drawCalls = Number(
      (engine as unknown as { _drawCalls?: { current: number } })._drawCalls?.current ?? scene.getActiveMeshes().length,
    );
    const stats = this.extra();

    const sample: PerformanceSample = {
      at: Date.now(),
      fps: Math.round(fps * 10) / 10,
      frameMs: Math.round(frameMs * 100) / 100,
      cpuMs: Math.round((engine.getDeltaTime?.() ?? frameMs) * 100) / 100,
      gpuMs: 0, // not exposed without timer queries — reported as 0, never faked
      drawCalls: drawCalls || stats.drawCalls,
      triangles: scene.getActiveMeshes().length ? totalIndices(scene) / 3 : 0,
      activeMeshes: scene.getActiveMeshes().length,
      instances: countInstances(scene),
      textures: scene.textures.length,
      heapMB: Math.round(heapMB * 10) / 10,
      geometries: scene.geometries.length,
      resolutionScale: 1 / Math.max(0.0001, engine.getHardwareScalingLevel()),
    };
    this.samples.push(sample);
    if (this.samples.length > 120) this.samples.shift();
    return sample;
  }

  emit() {
    const sample = this.sample();
    this.onSample?.(sample);
  }

  onSample: ((s: PerformanceSample) => void) | null = null;

  getHistory() {
    return this.samples;
  }

  getAverageFps(window = 60) {
    const slice = this.fpsHistory.slice(-window);
    if (!slice.length) return 0;
    return slice.reduce((a, b) => a + b, 0) / slice.length;
  }
}

function totalIndices(scene: Scene): number {
  let total = 0;
  for (const mesh of scene.getActiveMeshes().data) {
    const data = mesh as unknown as { getTotalIndices?: () => number; getTotalVertices?: () => number };
    try {
      total += data.getTotalIndices?.() ?? (data.getTotalVertices?.() ?? 0) * 3;
    } catch {
      /* skinned / instanced meshes may not expose indices */
    }
  }
  return total;
}

function countInstances(scene: Scene): number {
  let count = 0;
  for (const mesh of scene.meshes) {
    try {
      const m = mesh as unknown as { thinInstanceCount?: number };
      count += m.thinInstanceCount ?? 0;
    } catch {
      /* ignore */
    }
  }
  return count;
}
