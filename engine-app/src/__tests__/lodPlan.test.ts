import { describe, expect, it } from 'vitest';
import { lodLevelFor, lodSaving, planLod, worthLod, LOD_MIN_TRIANGLES } from '../engine/optimise/lodPlan';

describe('planLod — distance planning', () => {
  it('always starts at full detail and then only gets cheaper', () => {
    const slots = planLod({ radius: 2, triangles: 4000 });
    expect(slots[0].ratio).toBe(1);
    expect(slots[0].distance).toBe(0);
    for (let i = 1; i < slots.length; i += 1) {
      expect(slots[i].ratio).toBeLessThan(slots[i - 1].ratio);
      expect(slots[i].distance).toBeGreaterThan(slots[i - 1].distance);
      expect(slots[i].triangles).toBeLessThan(slots[i - 1].triangles);
    }
  });

  it('switches large objects later than small ones (screen-size, not metres)', () => {
    const small = planLod({ radius: 0.5, triangles: 4000 });
    const large = planLod({ radius: 20, triangles: 4000 });
    expect(large[1].distance).toBeGreaterThan(small[1].distance * 3);
  });

  it('never places a switch beyond the camera far plane', () => {
    const slots = planLod({ radius: 50, triangles: 4000, farPlane: 120 });
    for (const slot of slots) expect(slot.distance).toBeLessThanOrEqual(120);
    expect(slots[slots.length - 1].distance).toBeLessThanOrEqual(120);
  });

  it('a cheaper quality profile switches sooner', () => {
    const high = planLod({ radius: 5, triangles: 4000, qualityScale: 1 });
    const low = planLod({ radius: 5, triangles: 4000, qualityScale: 0.5 });
    expect(low[1].distance).toBeLessThan(high[1].distance);
  });

  it('reports the triangle budget each level draws', () => {
    const slots = planLod({ radius: 1, triangles: 10000 });
    expect(slots[0].triangles).toBe(10000);
    expect(slots[1].triangles).toBe(5000);
    expect(lodSaving(slots)).toBeGreaterThan(0.8);
  });

  it('drops ratios that are invalid instead of producing NaN geometry', () => {
    const slots = planLod({ radius: 1, triangles: 1000, ratios: [1, 0, -2, 0.5, 1.5] });
    expect(slots.map((s) => s.ratio)).toEqual([1, 0.5]);
  });
});

describe('lodLevelFor', () => {
  const distances = [0, 20, 60, 180];

  it('picks the authored mesh inside the first threshold', () => {
    expect(lodLevelFor(0, distances)).toBe(0);
    expect(lodLevelFor(19.9, distances)).toBe(0);
  });

  it('steps up exactly at each threshold', () => {
    expect(lodLevelFor(20, distances)).toBe(1);
    expect(lodLevelFor(59.9, distances)).toBe(1);
    expect(lodLevelFor(60, distances)).toBe(2);
    expect(lodLevelFor(179, distances)).toBe(2);
    expect(lodLevelFor(400, distances)).toBe(3);
  });

  it('handles an empty chain without throwing', () => {
    expect(lodLevelFor(100, [])).toBe(0);
  });
});

describe('worthLod', () => {
  it('skips meshes that are too small for an LOD chain to pay for itself', () => {
    expect(worthLod(LOD_MIN_TRIANGLES - 1)).toBe(false);
    expect(worthLod(LOD_MIN_TRIANGLES)).toBe(true);
    expect(worthLod(12000)).toBe(true);
  });
});
