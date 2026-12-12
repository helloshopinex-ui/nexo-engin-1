/**
 * NEXO Engine Kernel — the system registry.
 *
 * The engine grew organically: `RenderingManager` holds the scene and owns the
 * frame, while ~15 systems hang off it as fields. That still works, but it gives
 * every system an implicit dependency on every other one and no place to declare
 * *when* it runs, *what* it needs, or *how much* it is allowed to cost.
 *
 * This module adds the missing layer without moving any existing code:
 *
 *   · a system declares `phase` (frame order) + `priority` (within the phase)
 *   · it receives an `EngineKernel` instead of the whole RenderingManager
 *   · optional `budgetMs` is measured every frame and reported when exceeded
 *   · optional `onQualityChanged` lets it react to a LOW/MEDIUM/ULTRA switch
 *   · failures are contained: one throwing system is disabled and reported, the
 *     rest of the frame still runs (the existing `guard()` behaviour, generalised)
 *
 * Nothing here is decorative — the kernel is the thing that runs the frame, and
 * `RenderingManager.stepFrame` delegates to it. Systems that misbehave show up in
 * the profiler with a real measured millisecond cost.
 */

export type SystemPhase =
  /** Input, timers, simulation clocks. */
  | 'input'
  /** Physics step, character movement. */
  | 'simulate'
  /** Streaming, LOD, culling decisions. */
  | 'stream'
  /** Animation, particles, IK. */
  | 'animate'
  /** Anything that changes the transform hierarchy. */
  | 'transform'
  /** Shadow/light updates that must precede rendering. */
  | 'prepass'
  /** Camera and view-dependent state. */
  | 'camera'
  /** Per-frame bookkeeping, profiling, HUD. */
  | 'late';

const PHASE_ORDER: SystemPhase[] = ['input', 'simulate', 'stream', 'animate', 'transform', 'prepass', 'camera', 'late'];

export interface SystemContext {
  /** Seconds since the previous frame (clamped, so a tab-switch cannot explode physics). */
  dt: number;
  /** Seconds since boot. */
  elapsed: number;
  /** Monotonic frame counter. */
  frame: number;
  /** Current quality profile; systems use it to shed work on weak hardware. */
  quality: 'low' | 'medium' | 'high' | 'ultra';
}

export interface EngineSystem {
  /** Stable id, shown in the profiler. */
  readonly id: string;
  /** Human label. */
  readonly label: string;
  phase: SystemPhase;
  /** Lower runs first inside a phase. */
  priority?: number;
  /** Soft per-frame budget; exceeding it is reported, never enforced by killing work. */
  budgetMs?: number;
  enabled?: boolean;
  init?: (kernel: EngineKernel) => void | Promise<void>;
  update: (ctx: SystemContext) => void;
  onQualityChanged?: (quality: SystemContext['quality']) => void;
  dispose?: () => void;
}

export interface SystemStat {
  id: string;
  label: string;
  phase: SystemPhase;
  enabled: boolean;
  /** Last frame's cost in ms (0 when it did not run). */
  lastMs: number;
  /** Exponential moving average of the cost. */
  avgMs: number;
  /** Highest single-frame cost seen since boot. */
  peakMs: number;
  /** Times the system threw and was disabled. */
  failures: number;
  /** Last error text, if any. */
  error: string | null;
  /** True when the average exceeded the declared budget. */
  overBudget: boolean;
}

export class EngineKernel {
  private systems = new Map<string, EngineSystem>();
  private stats = new Map<string, SystemStat>();
  private frame = 0;
  private elapsed = 0;
  private quality: SystemContext['quality'] = 'medium';
  private order: EngineSystem[] = [];
  private dirty = true;
  private bootTime = Date.now();

  /** Registering twice under the same id replaces the earlier system. */
  register(system: EngineSystem): this {
    if (this.systems.has(system.id)) {
      const previous = this.systems.get(system.id)!;
      previous.dispose?.();
    }
    this.systems.set(system.id, system);
    this.stats.set(system.id, {
      id: system.id,
      label: system.label,
      phase: system.phase,
      enabled: system.enabled !== false,
      lastMs: 0,
      avgMs: 0,
      peakMs: 0,
      failures: 0,
      error: null,
      overBudget: false,
    });
    this.dirty = true;
    if (system.init) {
      void Promise.resolve(system.init(this)).catch((err) => this.disable(system.id, err));
    }
    return this;
  }

  unregister(id: string): boolean {
    const system = this.systems.get(id);
    if (!system) return false;
    system.dispose?.();
    this.systems.delete(id);
    this.stats.delete(id);
    this.dirty = true;
    return true;
  }

  get(id: string): EngineSystem | undefined {
    return this.systems.get(id);
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const system = this.systems.get(id);
    if (!system) return false;
    system.enabled = enabled;
    const stat = this.stats.get(id);
    if (stat) {
      stat.enabled = enabled;
      if (enabled) stat.error = null;
    }
    this.dirty = true;
    return true;
  }

  setQuality(quality: SystemContext['quality']): void {
    if (this.quality === quality) return;
    this.quality = quality;
    for (const system of this.systems.values()) {
      try {
        system.onQualityChanged?.(quality);
      } catch (err) {
        this.disable(system.id, err);
      }
    }
  }

  getQuality(): SystemContext['quality'] {
    return this.quality;
  }

  private disable(id: string, err: unknown): void {
    const stat = this.stats.get(id);
    const system = this.systems.get(id);
    if (system) system.enabled = false;
    if (stat) {
      stat.enabled = false;
      stat.failures += 1;
      stat.error = err instanceof Error ? err.message : String(err);
    }
    // A failing system must not take the frame down with it.
    console.warn(`[nexo] system "${id}" disabled:`, err);
  }

  private rebuild(): void {
    const phaseIndex = (phase: SystemPhase) => PHASE_ORDER.indexOf(phase);
    this.order = [...this.systems.values()]
      .filter((system) => system.enabled !== false)
      .sort((a, b) => phaseIndex(a.phase) - phaseIndex(b.phase) || (a.priority ?? 100) - (b.priority ?? 100));
    this.dirty = false;
  }

  /**
   * Runs one frame. `dt` is clamped to 100 ms so that a backgrounded tab does not
   * hand physics a one-second step when it comes back.
   */
  step(rawDt: number): void {
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    this.elapsed = (Date.now() - this.bootTime) / 1000;
    this.frame += 1;
    if (this.dirty) this.rebuild();
    const ctx: SystemContext = { dt, elapsed: this.elapsed, frame: this.frame, quality: this.quality };

    // Iterate a snapshot: a system may unregister another one.
    for (const system of this.order) {
      if (system.enabled === false) continue;
      const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
      try {
        system.update(ctx);
      } catch (err) {
        this.disable(system.id, err);
        continue;
      }
      const cost = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
      const stat = this.stats.get(system.id);
      if (!stat) continue;
      stat.lastMs = cost;
      // EMA with a fast first value, then a long memory (0.1) so spikes are visible.
      stat.avgMs = stat.avgMs === 0 ? cost : stat.avgMs * 0.9 + cost * 0.1;
      if (cost > stat.peakMs) stat.peakMs = cost;
      const budget = system.budgetMs;
      stat.overBudget = typeof budget === 'number' ? stat.avgMs > budget : false;
    }
    if (this.dirty) this.rebuild();
  }

  /** Snapshot for the profiler — plain data, safe to render. */
  getStats(): SystemStat[] {
    return PHASE_ORDER.flatMap((phase) =>
      [...this.stats.values()].filter((s) => s.phase === phase).sort((a, b) => b.avgMs - a.avgMs),
    );
  }

  /** Total measured system cost for the last frame. */
  getTotalMs(): number {
    let total = 0;
    for (const stat of this.stats.values()) total += stat.enabled ? stat.lastMs : 0;
    return total;
  }

  getFrame(): number {
    return this.frame;
  }

  disposeAll(): void {
    for (const system of this.systems.values()) {
      try {
        system.dispose?.();
      } catch {
        // disposal errors are noise at shutdown
      }
    }
    this.systems.clear();
    this.stats.clear();
    this.order = [];
    this.dirty = true;
  }
}
