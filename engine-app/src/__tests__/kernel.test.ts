import { describe, expect, it, vi } from 'vitest';
import { EngineKernel } from '../engine/core/kernel';

/**
 * The kernel decides frame order and contains failures. Both are load-bearing:
 * a system that runs before physics, or one that kills the loop when it throws,
 * produces bugs that look like unrelated rendering glitches.
 */
describe('EngineKernel', () => {
  it('runs systems in declared phase order, then by priority', () => {
    const kernel = new EngineKernel();
    const seen: string[] = [];
    const mk = (id: string, phase: Parameters<EngineKernel['register']>[0]['phase'], priority = 100) => ({
      id,
      label: id,
      phase,
      priority,
      update: () => seen.push(id),
    });
    // Registered out of order on purpose.
    kernel.register(mk('late-low', 'late', 50));
    kernel.register(mk('sim-b', 'simulate', 200));
    kernel.register(mk('anim', 'animate'));
    kernel.register(mk('sim-a', 'simulate', 10));
    kernel.register(mk('input', 'input'));
    kernel.step(1 / 60);
    expect(seen).toEqual(['input', 'sim-a', 'sim-b', 'anim', 'late-low']);
  });

  it('clamps dt so a backgrounded tab cannot hand physics a one-second step', () => {
    const kernel = new EngineKernel();
    let received = -1;
    kernel.register({ id: 'x', label: 'x', phase: 'simulate', update: (ctx) => (received = ctx.dt) });
    kernel.step(5);
    expect(received).toBeCloseTo(0.1, 5);
    kernel.step(-2);
    expect(received).toBe(0);
  });

  it('disables a throwing system and keeps the frame alive', () => {
    const kernel = new EngineKernel();
    const after = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    kernel.register({ id: 'bad', label: 'bad', phase: 'simulate', update: () => { throw new Error('boom'); } });
    kernel.register({ id: 'good', label: 'good', phase: 'transform', update: after });
    kernel.step(1 / 60);
    kernel.step(1 / 60);
    expect(after).toHaveBeenCalledTimes(2); // the healthy system never stopped
    const stats = kernel.getStats();
    const bad = stats.find((s) => s.id === 'bad')!;
    expect(bad.enabled).toBe(false);
    expect(bad.failures).toBe(1); // disabled once, not re-thrown every frame
    expect(bad.error).toBe('boom');
    warn.mockRestore();
  });

  it('measures cost and flags a system over its declared budget', () => {
    const kernel = new EngineKernel();
    kernel.register({
      id: 'spendy',
      label: 'spendy',
      phase: 'simulate',
      budgetMs: 0.0001,
      update: () => {
        // Busy-wait a hair so the measured cost is real, not assumed.
        const until = performance.now() + 2;
        while (performance.now() < until) {
          /* spin */
        }
      },
    });
    kernel.step(1 / 60);
    const stat = kernel.getStats()[0];
    expect(stat.peakMs).toBeGreaterThan(1);
    expect(stat.overBudget).toBe(true);
  });

  it('reports quality changes to every system, and contains a bad handler', () => {
    const kernel = new EngineKernel();
    const hits: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    kernel.register({
      id: 'ok',
      label: 'ok',
      phase: 'simulate',
      update: () => {},
      onQualityChanged: (q) => hits.push(`ok:${q}`),
    });
    kernel.register({
      id: 'throws',
      label: 'throws',
      phase: 'simulate',
      update: () => {},
      onQualityChanged: () => {
        throw new Error('nope');
      },
    });
    kernel.setQuality('low');
    expect(hits).toEqual(['ok:low']);
    expect(kernel.getStats().find((s) => s.id === 'throws')!.enabled).toBe(false);
    // Setting the same value again is a no-op.
    kernel.setQuality('low');
    expect(hits).toEqual(['ok:low']);
    warn.mockRestore();
  });

  it('reports the measured total cost of a frame', () => {
    const kernel = new EngineKernel();
    kernel.register({
      id: 'a',
      label: 'a',
      phase: 'simulate',
      update: () => {
        const until = performance.now() + 1;
        while (performance.now() < until) {
          /* spin */
        }
      },
    });
    kernel.register({ id: 'b', label: 'b', phase: 'late', update: () => {} });
    kernel.step(1 / 60);
    expect(kernel.getTotalMs()).toBeGreaterThan(0.5);
  });

  it('lets a system be switched off and back on', () => {
    const kernel = new EngineKernel();
    const run = vi.fn();
    kernel.register({ id: 'opt', label: 'opt', phase: 'simulate', update: run });
    kernel.step(1 / 60);
    expect(run).toHaveBeenCalledTimes(1);
    kernel.setEnabled('opt', false);
    kernel.step(1 / 60);
    expect(run).toHaveBeenCalledTimes(1);
    kernel.setEnabled('opt', true);
    kernel.step(1 / 60);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('replaces a system registered twice and disposes the old one', () => {
    const kernel = new EngineKernel();
    const dispose = vi.fn();
    kernel.register({ id: 'dup', label: 'v1', phase: 'simulate', update: () => {}, dispose });
    kernel.register({ id: 'dup', label: 'v2', phase: 'simulate', update: () => {} });
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(kernel.getStats().filter((s) => s.id === 'dup')).toHaveLength(1);
  });
});
