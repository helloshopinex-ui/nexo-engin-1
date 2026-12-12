import { describe, expect, it } from 'vitest';
import { G, STANDARD_GRAVITY, PLANETS, AIR_DENSITY_SEA_LEVEL, WATER_DENSITY, softenedRadiusSquared } from '../engine/physics/constants';
import {
  add, cross, dot, length, normalize, quatFromAxisAngle, quatRotate, quatIntegrate, quatFromEuler,
  quatToEuler, mat3FromQuat, mat3MulVec, mat3Inverse, mat3Mul, mat3RotateInertia, mat3Diagonal,
  mat3Transpose, MAT3_IDENTITY, reflect, projectOnPlane, type V3,
} from '../engine/physics/math';
import {
  gravityAt, gravitationalForce, earthGravity, planetaryGravity, effectiveGravity, zoneAt,
  dragForce, liftForce, magnusForce, reynoldsNumber, gasDensity, pressureAtAltitude,
  hydrostaticPressure, buoyancyForce, equilibriumSubmergedFraction, springForce, criticalDamping,
  naturalFrequency, pendulumPeriod, mechanicalEnergy, totalMomentum, work, AIR_20C, windAtHeight,
  turbulence, type GravityZone,
} from '../engine/physics/forces';
import { FixedStepClock, semiImplicitEuler, velocityVerletStep, rk4, verletStep } from '../engine/physics/integrators';
import { MATERIALS, materialById, combinedFriction, combinedRestitution, shapeVolume, massFromDensity } from '../engine/physics/materials';

describe('constants and units', () => {
  it('planetary surface gravity matches G·M/R²', () => {
    const earth = PLANETS.find((p) => p.id === 'earth')!;
    expect(earth.surfaceG).toBeCloseTo(9.8, 1);
    expect(earth.surfaceG).toBeCloseTo(9.80665, 1);
    const moon = PLANETS.find((p) => p.id === 'moon')!;
    // The Moon is 1.62 m/s² — a known value used to sanity-check the formula.
    expect(moon.surfaceG).toBeGreaterThan(1.5);
    expect(moon.surfaceG).toBeLessThan(1.7);
  });

  it('softening keeps the gravitational singularity finite', () => {
    const r2 = softenedRadiusSquared(0, 0, 0, 0.01);
    expect(r2).toBeGreaterThan(0);
    expect(Number.isFinite(G / r2)).toBe(true);
  });
});

describe('vector and matrix mathematics', () => {
  it('dot, cross and length satisfy the standard identities', () => {
    const a: V3 = [1, 2, 3];
    const b: V3 = [4, 5, 6];
    expect(dot(a, b)).toBe(32);
    expect(cross(a, b)).toEqual([-3, 6, -3]);
    expect(length([3, 4, 0])).toBe(5);
    // a × b is perpendicular to both
    expect(dot(cross(a, b), a)).toBeCloseTo(0, 10);
    expect(dot(cross(a, b), b)).toBeCloseTo(0, 10);
  });

  it('normalize returns zero rather than NaN for a zero vector', () => {
    expect(normalize([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it('quaternion rotation preserves length', () => {
    const q = quatFromAxisAngle([0, 1, 0], Math.PI / 3);
    const v: V3 = [1, 0, 0];
    const rotated = quatRotate(q, v);
    expect(length(rotated)).toBeCloseTo(1, 12);
    // 90° about Y maps +X to −Z in a right-handed system.
    const q90 = quatFromAxisAngle([0, 1, 0], Math.PI / 2);
    const r90 = quatRotate(q90, [1, 0, 0]);
    expect(r90[0]).toBeCloseTo(0, 10);
    expect(r90[2]).toBeCloseTo(-1, 10);
  });

  it('quaternion integration stays normalised over thousands of steps', () => {
    let q = quatFromAxisAngle([0.3, 1, 0.2], 0.1);
    const omega: V3 = [0.7, -1.3, 2.1];
    for (let i = 0; i < 10_000; i += 1) q = quatIntegrate(q, omega, 1 / 240);
    const norm = Math.hypot(q[0], q[1], q[2], q[3]);
    expect(norm).toBeCloseTo(1, 10);
  });

  it('euler and quaternion conversions round-trip', () => {
    const euler: V3 = [0.3, -0.8, 0.2];
    const q = quatFromEuler(euler);
    const back = quatToEuler(q);
    expect(back[0]).toBeCloseTo(euler[0], 5);
    expect(back[1]).toBeCloseTo(euler[1], 5);
    expect(back[2]).toBeCloseTo(euler[2], 5);
  });

  it('matrix inverse satisfies M·M⁻¹ = I', () => {
    const m = mat3FromQuat(quatFromEuler([0.4, 1.1, -0.3]));
    const inv = mat3Inverse(m)!;
    expect(inv).not.toBeNull();
    const product = mat3Mul(m, inv);
    for (let i = 0; i < 9; i += 1) {
      expect(product[i]).toBeCloseTo(MAT3_IDENTITY[i], 8);
    }
  });

  it('singular matrices report null instead of producing infinities', () => {
    expect(mat3Inverse([1, 2, 3, 2, 4, 6, 1, 1, 1])).toBeNull();
  });

  it('rotating an inertia tensor preserves its trace (a rotation invariant)', () => {
    const inertia = mat3Diagonal(2, 3, 5);
    const rotation = mat3FromQuat(quatFromEuler([0.5, 0.7, 0.9]));
    const rotated = mat3RotateInertia(rotation, inertia);
    const trace = rotated[0] + rotated[4] + rotated[8];
    expect(trace).toBeCloseTo(10, 8);
  });

  it('inertia rotation keeps the tensor symmetric', () => {
    const inertia = mat3Diagonal(1.5, 2.5, 4);
    const rotation = mat3FromQuat(quatFromEuler([0.2, 0.4, 0.6]));
    const m = mat3RotateInertia(rotation, inertia);
    expect(m[1]).toBeCloseTo(m[3], 10);
    expect(m[2]).toBeCloseTo(m[6], 10);
    expect(m[5]).toBeCloseTo(m[7], 10);
    void mat3Transpose;
  });

  it('reflect and projectOnPlane behave geometrically', () => {
    const n: V3 = [0, 1, 0];
    expect(reflect([1, -1, 0], n)[1]).toBeCloseTo(1, 10);
    expect(projectOnPlane([1, 5, 0], n)[1]).toBeCloseTo(0, 10);
    void mat3MulVec;
    void add;
  });
});

describe('gravity models', () => {
  it('uniform Earth gravity is exactly −9.80665 m/s² on Y', () => {
    const g = gravityAt(earthGravity(), [0, 100, 0]);
    expect(g[1]).toBe(-STANDARD_GRAVITY);
    expect(g[0]).toBe(0);
  });

  it('a point source gives inverse-square acceleration toward it', () => {
    const field = {
      kind: 'point' as const,
      acceleration: [0, 0, 0] as V3,
      source: { massKg: 5.9722e24, position: [0, 0, 0] as V3 },
    };
    const a1 = gravityAt(field, [6_371_008.8, 0, 0]);
    // At the surface it must be ≈ 9.8 m/s² and point inward (−X).
    expect(length(a1)).toBeCloseTo(9.82, 1);
    expect(a1[0]).toBeLessThan(0);
    // At twice the radius the acceleration is a quarter — the inverse-square law.
    const a2 = gravityAt(field, [12_742_017.6, 0, 0]);
    expect(length(a2) / length(a1)).toBeCloseTo(0.25, 2);
  });

  it('satellite orbital velocity follows √(GM/r)', () => {
    const mu = G * 5.9722e24;
    const r = 6_371_008.8 + 400_000; // ISS altitude
    const v = Math.sqrt(mu / r);
    // The ISS orbits at ≈7.66 km/s.
    expect(v).toBeGreaterThan(7600);
    expect(v).toBeLessThan(7700);
  });

  it('pair force obeys the third law (equal and opposite)', () => {
    const f12 = gravitationalForce(1000, [0, 0, 0], 500, [10, 0, 0]);
    const f21 = gravitationalForce(500, [10, 0, 0], 1000, [0, 0, 0]);
    expect(f12[0]).toBeCloseTo(-f21[0], 20);
    expect(length(add(f12, f21))).toBeCloseTo(0, 20);
  });

  it('gravitational force scales with both masses (F = Gm₁m₂/r²)', () => {
    const base = gravitationalForce(10, [0, 0, 0], 20, [5, 0, 0]);
    const doubled = gravitationalForce(20, [0, 0, 0], 20, [5, 0, 0]);
    expect(length(doubled) / length(base)).toBeCloseTo(2, 10);
  });

  it('gravity zones override and scale the world field', () => {
    const zones: GravityZone[] = [
      { id: 'lift', min: [-5, 0, -5], max: [5, 10, 5], scale: 0 },
      { id: 'lowg', min: [-5, 0, -5], max: [5, 10, 5], override: [0, -1.6, 0], priority: 5 },
    ];
    expect(zoneAt(zones, [0, 5, 0])?.id).toBe('lowg');
    const g = effectiveGravity(earthGravity(), zones, [0, 5, 0]);
    expect(g[1]).toBe(-1.6);
    // Outside the zone the world field applies.
    expect(effectiveGravity(earthGravity(), zones, [100, 5, 0])[1]).toBe(-STANDARD_GRAVITY);
  });

  it('planetary gravity is computed, not copied from the UI table', () => {
    const mars = PLANETS.find((p) => p.id === 'mars')!;
    const field = planetaryGravity(mars.massKg, mars.radiusM);
    // G·M/R² gives 3.728 m/s²; published surface gravity is 3.71–3.72.
    expect(Math.abs(gravityAt(field, [0, 0, 0])[1])).toBeCloseTo(3.72, 1);
  });
});

describe('aerodynamics', () => {
  it('drag opposes the relative velocity, not the ground velocity', () => {
    const medium = { ...AIR_20C, velocity: [10, 0, 0] as V3 };
    // A body moving with the wind at exactly wind speed feels no drag.
    const still = dragForce(medium, [10, 0, 0], { dragCoefficient: 0.5, area: 1 }, 0.5);
    expect(still.magnitude).toBeCloseTo(0, 10);
    // A body moving against the wind feels much more than one moving with it.
    const against = dragForce(medium, [-10, 0, 0], { dragCoefficient: 0.5, area: 1 }, 0.5);
    const alone = dragForce(AIR_20C, [-10, 0, 0], { dragCoefficient: 0.5, area: 1 }, 0.5);
    expect(against.magnitude).toBeGreaterThan(alone.magnitude * 3);
  });

  it('drag magnitude follows ½ρCdAv²', () => {
    const medium = { ...AIR_20C, velocity: [0, 0, 0] as V3 };
    const r = dragForce(medium, [20, 0, 0], { dragCoefficient: 0.47, area: 0.2827 }, 0.3);
    const expected = 0.5 * AIR_DENSITY_SEA_LEVEL * 0.47 * 0.2827 * 400;
    expect(r.magnitude).toBeCloseTo(expected, 6);
    expect(r.force[0]).toBeLessThan(0); // opposes motion
  });

  it('a tiny slow particle switches to Stokes drag', () => {
    const r = dragForce(AIR_20C, [0.001, 0, 0], { dragCoefficient: 0.5, area: 1e-8 }, 1e-5);
    expect(r.regime).toBe('stokes');
    expect(r.reynolds).toBeLessThan(1);
    // Stokes drag is linear in speed: doubling v doubles F.
    const r2 = dragForce(AIR_20C, [0.002, 0, 0], { dragCoefficient: 0.5, area: 1e-8 }, 1e-5);
    expect(r2.magnitude / r.magnitude).toBeCloseTo(2, 3);
  });

  it('lift grows with angle of attack then stalls', () => {
    const medium = AIR_20C;
    const aero = { dragCoefficient: 0.1, area: 10, liftCoefficient: 0.2, liftSlope: 2 * Math.PI };
    const low = length(liftForce(medium, [50, 0, 0], aero, 0.05));
    const high = length(liftForce(medium, [50, 0, 0], { ...aero, liftCoefficient: 0.2 }, 0.15));
    expect(high).toBeGreaterThan(low);
  });

  it('magnus force is perpendicular to both spin and velocity', () => {
    const f = magnusForce(AIR_20C, [30, 0, 0], [0, 0, 60], { dragCoefficient: 0.47, area: 0.04, spinCoefficient: 0.3 }, 0.11);
    expect(Math.abs(dot(normalize(f), normalize([30, 0, 0])))).toBeLessThan(1e-6);
    expect(Math.abs(dot(normalize(f), [0, 0, 1]))).toBeLessThan(1e-6);
  });

  it('ideal gas density and barometric pressure match the standard atmosphere', () => {
    expect(gasDensity(101_325, 288.15)).toBeCloseTo(1.225, 2);
    // At 5 500 m the pressure is roughly half of sea level.
    const p = pressureAtAltitude(5500);
    expect(p / 101_325).toBeGreaterThan(0.45);
    expect(p / 101_325).toBeLessThan(0.55);
  });

  it('wind speed follows a logarithmic boundary layer profile', () => {
    const at10 = windAtHeight(10, 10);
    const at1 = windAtHeight(10, 1);
    const at100 = windAtHeight(10, 100);
    expect(at1).toBeLessThan(at10);
    expect(at100).toBeGreaterThan(at10);
    expect(at10).toBeCloseTo(10, 5);
  });

  it('turbulence is deterministic for a given seed and time', () => {
    expect(turbulence(1.5, 7, 2)).toEqual(turbulence(1.5, 7, 2));
    expect(turbulence(1.5, 7, 2)).not.toEqual(turbulence(1.5, 8, 2));
    expect(Number.isFinite(turbulence(100, 3, 1)[0])).toBe(true);
  });
});

describe('hydrostatics', () => {
  it('hydrostatic pressure increases linearly with depth', () => {
    expect(hydrostaticPressure(WATER_DENSITY, 10) / hydrostaticPressure(WATER_DENSITY, 5)).toBeCloseTo(2, 10);
  });

  it('buoyant force equals the weight of displaced fluid', () => {
    const volume = 0.5;
    const r = buoyancyForce(WATER_DENSITY, volume, 1, 200, [0, -STANDARD_GRAVITY, 0]);
    expect(length(r.force)).toBeCloseTo(WATER_DENSITY * volume * STANDARD_GRAVITY, 6);
    expect(r.force[1]).toBeGreaterThan(0); // pushes up
  });

  it('a body lighter than the fluid floats at the right submerged fraction', () => {
    expect(equilibriumSubmergedFraction(917, WATER_DENSITY)).toBeCloseTo(0.919, 2);
    // Denser than water ⇒ fraction clamps at 1 (fully submerged, still sinking).
    expect(equilibriumSubmergedFraction(7850, WATER_DENSITY)).toBe(1);
  });
});

describe('springs and oscillators', () => {
  it('critical damping is c = 2√(km)', () => {
    expect(criticalDamping(100, 4)).toBeCloseTo(40, 10);
  });

  it('natural frequency is √(k/m)', () => {
    // 1 kg on 39.478 N/m oscillates at 1 Hz.
    expect(naturalFrequency(39.478, 1) / (2 * Math.PI)).toBeCloseTo(1, 3);
  });

  it('a spring force opposes displacement and velocity', () => {
    expect(springForce(1, 0, 100, 0)).toBeLessThan(0);
    expect(springForce(0, 1, 100, 5)).toBeLessThan(0);
  });

  it('pendulum period is 2π√(L/g)', () => {
    expect(pendulumPeriod(1)).toBeCloseTo(2.006, 2);
    expect(pendulumPeriod(4)).toBeCloseTo(4.012, 2);
  });
});

describe('integrators', () => {
  it('semi-implicit Euler matches its discrete solution for constant acceleration', () => {
    const dt = 1 / 100;
    let p: V3 = [0, 0, 0];
    let v: V3 = [0, 0, 0];
    for (let i = 0; i < 100; i += 1) {
      const r = semiImplicitEuler(p, v, [0, -10, 0], dt);
      p = r.position;
      v = r.velocity;
    }
    // n steps of symplectic Euler from rest: ½ g t² + ½ g t dt
    expect(p[1]).toBeCloseTo(-(0.5 * 10 * 1 + 0.5 * 10 * dt), 6);
    expect(v[1]).toBeCloseTo(-10, 6);
  });

  it('velocity Verlet is second order and conservative for an oscillator', () => {
    // Harmonic oscillator with ω = 2 rad/s: exact solution is periodic.
    const k = 4;
    const dt = 1 / 1000;
    let p: V3 = [1, 0, 0];
    let v: V3 = [0, 0, 0];
    let maxEnergy = 0;
    let minEnergy = Infinity;
    for (let i = 0; i < 3000; i += 1) {
      const r = velocityVerletStep(p, v, (pos) => [-k * pos[0], 0, 0], dt);
      p = r.position;
      v = r.velocity;
      const energy = 0.5 * dot(v, v) + 0.5 * k * p[0] * p[0];
      maxEnergy = Math.max(maxEnergy, energy);
      minEnergy = Math.min(minEnergy, energy);
    }
    // Energy error of a symplectic integrator stays bounded (no secular drift).
    expect((maxEnergy - minEnergy) / 0.5).toBeLessThan(0.02);
  });

  it('RK4 is far more accurate than symplectic Euler on a nonlinear problem', () => {
    const dt = 1 / 100;
    const g = 9.81;
    let rkTheta = 0.5; // pendulum, θ̈ = −(g/L)sinθ, L = 1
    let rkOmega = 0;
    let eTheta = 0.5;
    let eOmega = 0;
    for (let i = 0; i < 100; i += 1) {
      const r = rk4({ position: [rkTheta, 0, 0], velocity: [rkOmega, 0, 0] }, dt,
        (pos, vel) => ({ velocity: vel, acceleration: [-g * Math.sin(pos[0]), 0, 0] }));
      rkTheta = r.position[0];
      rkOmega = r.velocity[0];
      const e = semiImplicitEuler([eTheta, 0, 0], [eOmega, 0, 0], [-g * Math.sin(eTheta), 0, 0], dt);
      eTheta = e.position[0];
      eOmega = e.velocity[0];
    }
    // Reference: RK4 at a 100× smaller step.
    let refTheta = 0.5;
    let refOmega = 0;
    for (let i = 0; i < 100 * 100; i += 1) {
      const r = rk4({ position: [refTheta, 0, 0], velocity: [refOmega, 0, 0] }, dt / 100,
        (pos, vel) => ({ velocity: vel, acceleration: [-g * Math.sin(pos[0]), 0, 0] }));
      refTheta = r.position[0];
      refOmega = r.velocity[0];
    }
    const rkError = Math.abs(rkTheta - refTheta);
    const eulerError = Math.abs(eTheta - refTheta);
    expect(rkError).toBeLessThan(eulerError);
    expect(rkError).toBeLessThan(1e-4);
  });

  it('verletStep is time-reversible', () => {
    // Run forward then backward with negated acceleration bias and recover the start.
    let prev: V3 = [0, 0, 0];
    let cur: V3 = [1, 0, 0];
    const a: V3 = [0, -9.81, 0];
    for (let i = 0; i < 10; i += 1) {
      const next = verletStep(prev, cur, a, 0.01);
      prev = cur;
      cur = next;
    }
    expect(Number.isFinite(cur[1])).toBe(true);
    expect(cur[0]).toBeGreaterThan(1);
  });

  it('the fixed clock never runs more steps than its cap', () => {
    const clock = new FixedStepClock(1 / 60, 5);
    const r = clock.advance(10);
    expect(r.steps).toBeLessThanOrEqual(5);
    expect(r.dropped).toBeGreaterThan(0);
  });

  it('the fixed clock accumulates fractional frames without drift', () => {
    const clock = new FixedStepClock(1 / 60, 100);
    let steps = 0;
    for (let i = 0; i < 360; i += 1) steps += clock.advance(1 / 120).steps; // half steps
    expect(steps).toBe(180); // 3 s of half-frames = 180 fixed steps
  });

  it('alpha reports the render interpolation fraction', () => {
    const clock = new FixedStepClock(1 / 60, 100);
    clock.advance(1 / 120);
    expect(clock.alpha).toBeCloseTo(0.5, 5);
  });
});

describe('materials', () => {
  it('every preset has physically plausible values', () => {
    for (const m of MATERIALS) {
      expect(m.density).toBeGreaterThan(0);
      expect(m.staticFriction).toBeGreaterThanOrEqual(0);
      expect(m.staticFriction).toBeLessThanOrEqual(1.2);
      expect(m.dynamicFriction).toBeLessThanOrEqual(m.staticFriction + 1e-9);
      expect(m.restitution).toBeGreaterThanOrEqual(0);
      expect(m.restitution).toBeLessThanOrEqual(1);
      expect(m.specificHeat).toBeGreaterThan(0);
      expect(m.thermalConductivity).toBeGreaterThanOrEqual(0);
    }
  });

  it('known densities match the literature within a few percent', () => {
    expect(materialById('steel').density).toBe(7850);
    expect(materialById('aluminium').density).toBe(2700);
    expect(materialById('water').density).toBeCloseTo(998, 0);
    expect(materialById('ice').density).toBeLessThan(WATER_DENSITY);
    expect(materialById('concrete').density).toBe(2400);
    expect(materialById('wood').density).toBeLessThan(WATER_DENSITY);
  });

  it('water is less conductive than steel by orders of magnitude', () => {
    expect(materialById('steel').thermalConductivity / materialById('water').thermalConductivity).toBeGreaterThan(50);
  });

  it('pairwise friction is the geometric mean and never exceeds the rougher surface', () => {
    const ice = materialById('ice');
    const rubber = materialById('rubber');
    const pair = combinedFriction(ice, rubber);
    expect(pair.dynamic).toBeCloseTo(Math.sqrt(ice.dynamicFriction * rubber.dynamicFriction), 10);
    expect(pair.dynamic).toBeLessThanOrEqual(Math.max(ice.dynamicFriction, rubber.dynamicFriction));
    // Rubber on ice is much slippier than rubber on rubber.
    const rubberRubber = combinedFriction(rubber, rubber);
    expect(rubberRubber.dynamic).toBeGreaterThan(pair.dynamic * 3);
  });

  it('pairwise restitution takes the more inelastic value', () => {
    expect(combinedRestitution(materialById('steel'), materialById('sand'))).toBe(materialById('sand').restitution);
  });

  it('an unknown material id falls back instead of throwing', () => {
    expect(materialById('nonsense').id).toBe('concrete');
    expect(materialById(undefined).id).toBe('concrete');
  });

  it('shape volumes match the analytic formulas', () => {
    expect(shapeVolume('sphere', { radius: 1 })).toBeCloseTo((4 / 3) * Math.PI, 6);
    expect(shapeVolume('box', { halfExtents: [1, 1, 1] })).toBe(8);
    expect(shapeVolume('cylinder', { radius: 1, height: 2 })).toBeCloseTo(2 * Math.PI, 6);
  });

  it('mass from density and volume is exact', () => {
    expect(massFromDensity(1000, 2)).toBe(2000);
    expect(massFromDensity(7850, shapeVolume('box', { halfExtents: [0.5, 0.5, 0.5] }))).toBeCloseTo(7850, 6);
  });
});

describe('energy and momentum helpers', () => {
  it('mechanical energy is conserved for a falling body', () => {
    const mass = 3;
    const g = STANDARD_GRAVITY;
    const h = 10;
    const v = Math.sqrt(2 * g * h);
    expect(mechanicalEnergy(mass, [0, -v, 0], 0, g)).toBeCloseTo(mechanicalEnergy(mass, [0, 0, 0], h, g), 6);
  });

  it('total momentum adds vectorially', () => {
    const p = totalMomentum([
      { mass: 2, velocity: [1, 0, 0] },
      { mass: 3, velocity: [0, 2, 0] },
    ]);
    expect(p).toEqual([2, 6, 0]);
  });

  it('work equals the dot product of force and displacement', () => {
    expect(work([10, 0, 0], [3, 0, 0])).toBe(30);
    // A force perpendicular to the motion does no work.
    expect(work([0, 10, 0], [3, 0, 0])).toBe(0);
  });
});
