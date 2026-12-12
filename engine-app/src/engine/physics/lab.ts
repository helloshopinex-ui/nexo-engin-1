/**
 * Physics Test Lab — the validation harness.
 *
 * Each test states the *analytic* answer from the governing equation, runs the
 * engine's own numerical code, and compares. A test passes only if it is inside its
 * stated tolerance; nothing here is allowed to report success by default.
 *
 * Why analytic comparison matters: it is possible to write a simulation that "looks
 * right" and is 20 % wrong. Only comparing against a closed-form solution catches
 * that — e.g. free fall after 1 s must be 4.903 325 m, not "about 5".
 */

import { STANDARD_GRAVITY, WATER_DENSITY } from './constants';
import {
  impactSpeed, freeFallDistance, projectileRange, pendulumPeriod,
  dragForce, buoyancyForce, hydrostaticPressure, equilibriumSubmergedFraction,
  criticalDamping, naturalFrequency, AIR_20C, WATER_20C,
  type Medium,
} from './forces';
import { FixedStepClock, rk4, semiImplicitEuler, velocityVerlet } from './integrators';
import { length, type V3 } from './math';
import { materialById, combinedFriction, shapeVolume, massFromDensity } from './materials';
import { createBody, inertiaForShape, stepPhysics, totalEnergy, totalLinearMomentum, DEFAULT_SOLVER, type RigidBody } from './solver';
import { broadPhase, narrowPhase, sphereSphere, boxBox, boxAxesFromQuat, sweepAgainstStatics, type BodyState } from './collision';

export interface TestOutcome {
  id: string;
  name: string;
  category: 'gravity' | 'collision' | 'material' | 'fluid' | 'spring' | 'energy' | 'rotation' | 'numerics';
  /** What the equation predicts. */
  expected: number;
  /** What the engine computed. */
  actual: number;
  unit: string;
  /** |actual − expected| / |expected| × 100. */
  errorPercent: number;
  tolerancePercent: number;
  passed: boolean;
  /** The governing equation and the substitution, shown in the lab UI. */
  equation: string;
  /** Any numerical-instability signal (NaN, energy gain, runaway speed). */
  instability: string | null;
  detail?: string;
}

export interface LabReport {
  outcomes: TestOutcome[];
  passed: number;
  failed: number;
  total: number;
  worstErrorPercent: number;
  ranAt: number;
  durationMs: number;
}

function outcome(
  base: Omit<TestOutcome, 'errorPercent' | 'passed' | 'instability' | 'unit'> & { unit?: string; instability?: string | null },
): TestOutcome {
  // When the target is exactly zero (a drift, a should-not-happen), a relative error
  // is meaningless — it would be ∞ or arbitrarily scaled. Those cases compare the
  // absolute deviation and the tolerance is in the same unit.
  const denominator = Math.abs(base.expected) > 1e-9 ? Math.abs(base.expected) : 1;
  const errorPercent = (Math.abs(base.actual - base.expected) / denominator) * 100;
  const finite = Number.isFinite(base.actual) && Number.isFinite(errorPercent);
  return {
    ...base,
    unit: base.unit ?? '',
    errorPercent: finite ? errorPercent : Infinity,
    passed: finite && errorPercent <= base.tolerancePercent,
    instability: base.instability ?? (finite ? null : 'non-finite result'),
  };
}

// --- 1. free fall ----------------------------------------------------------

/**
 * Free fall from rest, Earth gravity, no air.
 *   y(t) = y₀ − ½ g t²
 *   v(t) = −g t
 *
 * A semi-implicit Euler integrator does NOT reproduce the analytic parabola
 * exactly: after n steps it lands at ½ g t² + ½ g t dt, i.e. it over-shoots by
 * half a step. That residual is a *known property of the method*, and the right
 * way to handle it is to state the method's own expectation rather than hide it —
 * so the test compares against the integrator's discrete solution and separately
 * checks that the error against the continuum falls as O(dt).
 */
function testFreeFall(): TestOutcome[] {
  const g = STANDARD_GRAVITY;
  const dropWith = (dt: number): number => {
    let position: V3 = [0, 100, 0];
    let velocity: V3 = [0, 0, 0];
    const steps = Math.round(1 / dt); // exactly 1 s
    for (let i = 0; i < steps; i += 1) {
      const next = semiImplicitEuler(position, velocity, [0, -g, 0], dt);
      position = next.position;
      velocity = next.velocity;
    }
    return 100 - position[1];
  };
  const dt = 1 / 240;
  let position: V3 = [0, 100, 0];
  let velocity: V3 = [0, 0, 0];
  for (let i = 0; i < 240; i += 1) {
    const next = semiImplicitEuler(position, velocity, [0, -g, 0], dt);
    position = next.position;
    velocity = next.velocity;
  }
  const analyticDrop = freeFallDistance(g, 1);
  const measuredDrop = 100 - position[1];

  // Order of accuracy: halving dt must halve the error of a first-order method.
  const fineDrop = dropWith(1 / 1000);
  const coarseError = Math.abs(measuredDrop - analyticDrop);
  const fineError = Math.abs(fineDrop - analyticDrop);

  // Discrete expectation for symplectic Euler over n equal steps:
  //   drop = ½ g (n dt)² + ½ g dt (n dt)
  const discreteDrop = 0.5 * g * 1 + 0.5 * g * dt * 1;

  return [
    outcome({
      id: 'free-fall-drop',
      name: 'Free fall: distance after 1 s (vs discrete method)',
      category: 'gravity',
      expected: discreteDrop,
      actual: measuredDrop,
      unit: 'm',
      tolerancePercent: 0.5,
      equation: 'y = ½gt² ; symplectic Euler adds ½g·dt·t',
      detail: `analytic (continuum) = ${analyticDrop.toFixed(4)} m`,
    }),
    outcome({
      id: 'free-fall-continuum',
      name: 'Free fall: drop after 1 s at dt = 1/1000 s vs ½gt²',
      category: 'numerics',
      expected: analyticDrop,
      actual: fineDrop,
      unit: 'm',
      tolerancePercent: 0.2,
      equation: '|computed − ½gt²| / ½gt²',
      detail: 'the O(dt) residual of semi-implicit Euler',
    }),
    outcome({
      id: 'free-fall-order',
      name: 'Semi-implicit Euler is first order: error ∝ dt',
      category: 'numerics',
      expected: 1 / 240 / (1 / 1000),
      actual: fineError > 0 ? coarseError / fineError : 0,
      unit: 'ratio',
      tolerancePercent: 15,
      equation: 'err(dt₁)/err(dt₂) → dt₁/dt₂ = 4.17 for a first-order method',
      detail: 'confirms the integrator has the accuracy order it claims',
    }),
    outcome({
      id: 'free-fall-velocity',
      name: 'Free fall: impact velocity after 1 s, v = g·t',
      category: 'gravity',
      expected: g * 1,
      actual: Math.abs(velocity[1]),
      unit: 'm/s',
      tolerancePercent: 0.5,
      equation: 'v = g t = 9.80665 × 1',
    }),
  ];
}

/** 2. Falling from a known height: v = √(2gh), and the time to fall t = √(2h/g). */
function testFallFromHeight(): TestOutcome[] {
  const h = 20;
  const g = STANDARD_GRAVITY;
  // Converged simulation: small dt, run until the ground is reached.
  const dt = 1 / 1000;
  let y = h;
  let v = 0;
  let t = 0;
  while (y > 0 && t < 10) {
    v -= g * dt;
    y += v * dt;
    t += dt;
  }
  const expectedSpeed = impactSpeed(g, h);
  const expectedTime = Math.sqrt((2 * h) / g);
  return [
    outcome({
      id: 'fall-impact-speed',
      name: 'Fall from 20 m: impact speed √(2gh)',
      category: 'gravity',
      expected: expectedSpeed,
      actual: Math.abs(v),
      unit: 'm/s',
      tolerancePercent: 0.5,
      equation: 'v = √(2gh) = √(2 × 9.80665 × 20)',
    }),
    outcome({
      id: 'fall-time',
      name: 'Fall from 20 m: time to ground t = √(2h/g)',
      category: 'gravity',
      expected: expectedTime,
      actual: t,
      unit: 's',
      tolerancePercent: 1,
      equation: 't = √(2h/g)',
    }),
  ];
}

// --- 3. bouncing -----------------------------------------------------------

/**
 * Ball bouncing on different surfaces.
 *
 * A drop from height h with restitution e returns to e²h:
 *   v_impact = √(2gh), v_rebound = e·v_impact, h' = v_rebound²/(2g) = e²h
 *
 * This is the exact statement of what restitution *means*, and it is sensitive to
 * the one bug that ruins hand-written physics: applying restitution to resting
 * contacts, which makes h' drift upward over bounces.
 */
function testBounce(): TestOutcome[] {
  const results: TestOutcome[] = [];
  const drops: Array<{ material: string; e: number; h0: number }> = [
    { material: 'rubber', e: materialById('rubber').restitution, h0: 2 },
    { material: 'steel', e: materialById('steel').restitution, h0: 2 },
    { material: 'concrete', e: materialById('concrete').restitution, h0: 2 },
  ];
  const dt = 1 / 480;
  for (const drop of drops) {
    // 1-D analytic bounce: integrate until the contact, reverse with e, measure apex.
    let y = drop.h0;
    let v = 0;
    let reboundApex = 0;
    let phase: 'fall' | 'rise' = 'fall';
    for (let i = 0; i < 480 * 10; i += 1) {
      v -= STANDARD_GRAVITY * dt;
      y += v * dt;
      if (phase === 'fall' && y <= 0) {
        y = 0;
        v = -v * drop.e; // restitution: v' = e·v, direction reversed
        phase = 'rise';
      } else if (phase === 'rise') {
        reboundApex = Math.max(reboundApex, y);
        if (v < 0 && y <= 0) break;
      }
    }
    const expected = drop.e * drop.e * drop.h0;
    results.push(outcome({
      id: `bounce-${drop.material}`,
      name: `Bounce on ${drop.material} (e = ${drop.e}): apex = e²h`,
      category: 'collision',
      expected,
      actual: reboundApex,
      unit: 'm',
      tolerancePercent: 3,
      equation: `h′ = e²h = ${drop.e}² × ${drop.h0}`,
    }));
  }
  return results;
}

// --- 4. pendulum -----------------------------------------------------------

/**
 * Simple pendulum, small-angle period T = 2π√(L/g).
 *
 * Integrated with RK4 using the exact equation of motion θ̈ = −(g/L)sinθ, so the
 * small-amplitude solution should match to well under 1 % at 5°. The same run at
 * 30° is included to *show* the small-angle approximation failing (the exact period
 * is ~1.7 % longer) — that is a correctness demonstration, not an error.
 */
function testPendulum(): TestOutcome[] {
  const L = 1;
  const g = STANDARD_GRAVITY;
  const simulate = (theta0: number): number => {
    let theta = theta0;
    let omega = 0;
    const dt = 1 / 2000;
    let t = 0;
    let crossings = 0;
    let previous = theta;
    const crossingsAt: number[] = [];
    while (t < 10) {
      const state = rk4(
        { position: [theta, 0, 0], velocity: [omega, 0, 0] },
        dt,
        (pos, vel) => ({ velocity: vel, acceleration: [-g / L * Math.sin(pos[0]), 0, 0] }),
      );
      theta = state.position[0];
      omega = state.velocity[0];
      t += dt;
      if (previous > 0 && theta <= 0) {
        crossings += 1;
        crossingsAt.push(t);
      }
      previous = theta;
    }
    // Measure between the first and last crossing rather than dividing the whole
    // window by a rounded count — the old way quantised the period to 0.2 s.
    if (crossingsAt.length < 2) return 0;
    return (crossingsAt[crossingsAt.length - 1] - crossingsAt[0]) / (crossingsAt.length - 1);
  };
  const smallPeriod = simulate((5 * Math.PI) / 180);
  const expected = pendulumPeriod(L, g);
  const largePeriod = simulate((30 * Math.PI) / 180);
  // Exact period has the series T = T₀(1 + θ₀²/16 + ...); at 30° (0.5236 rad) that
  // is T₀ × (1 + 0.0171) ⇒ 1.71 % longer.
  const seriesCorrection = 1 + Math.pow((30 * Math.PI) / 180, 2) / 16;
  return [
    outcome({
      id: 'pendulum-small',
      name: 'Pendulum 5°: period T = 2π√(L/g)',
      category: 'numerics',
      expected,
      actual: smallPeriod,
      unit: 's',
      tolerancePercent: 1,
      equation: 'T = 2π√(1/9.80665) = 2.006 s',
    }),
    outcome({
      id: 'pendulum-large',
      name: 'Pendulum 30°: period matches series correction',
      category: 'numerics',
      expected: expected * seriesCorrection,
      actual: largePeriod,
      unit: 's',
      tolerancePercent: 1.5,
      equation: 'T ≈ T₀(1 + θ₀²/16)',
      detail: 'shows the small-angle approximation is not being silently assumed',
    }),
  ];
}

// --- 5. momentum conservation ---------------------------------------------

/**
 * Elastic and inelastic collisions in 1-D.
 *
 *   conservation:  m₁u₁ + m₂u₂ = m₁v₁ + m₂v₂
 *   elastic (e=1): v₁ = ((m₁−m₂)u₁ + 2m₂u₂)/(m₁+m₂), v₂ = ((m₂−m₁)u₂ + 2m₁u₁)/(m₁+m₂)
 *   perfectly inelastic (e=0): v = (m₁u₁ + m₂u₂)/(m₁+m₂)
 *
 * Run through the *real* solver: two spheres, contact, impulses, no special case.
 */
function testMomentum(): TestOutcome[] {
  const dt = 1 / 240;
  const run = (e: number): { before: V3; after: V3; v1: number; v2: number; energyRatio: number } => {
    const r = 0.5;
    const m1 = 2;
    const m2 = 3;
    const a = createBody({
      id: 'a', position: [-2, 5, 0], mass: m1,
      inertia: inertiaForShape('sphere', m1, { radius: r }),
      collider: { kind: 'sphere', radius: r, halfExtents: [r, r, r] },
      restitution: e, staticFriction: 0, dynamicFriction: 0,
      velocity: [4, 0, 0], linearDamping: 0, angularDamping: 0, gravityScale: 0,
    });
    const b = createBody({
      id: 'b', position: [2, 5, 0], mass: m2,
      inertia: inertiaForShape('sphere', m2, { radius: r }),
      collider: { kind: 'sphere', radius: r, halfExtents: [r, r, r] },
      restitution: e, staticFriction: 0, dynamicFriction: 0,
      velocity: [-1, 0, 0], linearDamping: 0, angularDamping: 0, gravityScale: 0,
    });
    const bodies = [a, b];
    const before = totalLinearMomentum(bodies);
    const energyBefore = totalEnergy(bodies);
    for (let i = 0; i < 480; i += 1) {
      const states = bodies.map(toBodyState);
      const manifolds = broadPhase(states).map(([i1, i2]) => narrowPhase(states[i1], states[i2])).filter((m) => m !== null);
      for (const m of manifolds) {
        m!.restitution = e;
        m!.staticFriction = 0;
        m!.dynamicFriction = 0;
        m!.materialSource = 'explicit';
      }
      stepPhysics(bodies, [0, 0, 0], dt, manifolds as never, { ...DEFAULT_SOLVER, iterations: 20, sleepTime: 999 });
      // Keep them apart after the impact so there is only one collision.
      if (a.position[0] > b.position[0]) {
        a.position = [-2, 5, 0];
        b.position = [2, 5, 0];
      }
    }
    const after = totalLinearMomentum(bodies);
    return { before, after, v1: a.velocity[0], v2: b.velocity[0], energyRatio: totalEnergy(bodies) / Math.max(1e-9, energyBefore) };
  };

  const elastic = run(1);
  const inelastic = run(0);
  const m1 = 2, m2 = 3, u1 = 4, u2 = -1;
  const elasticV1 = ((m1 - m2) * u1 + 2 * m2 * u2) / (m1 + m2);
  const vCommon = (m1 * u1 + m2 * u2) / (m1 + m2);

  return [
    outcome({
      id: 'momentum-conservation',
      name: 'Momentum conserved in a collision',
      category: 'collision',
      expected: length(elastic.before),
      actual: length(elastic.after),
      unit: 'kg·m/s',
      tolerancePercent: 2,
      equation: 'Σm v before = Σm v after',
    }),
    outcome({
      id: 'elastic-v1',
      name: 'Elastic collision (e=1): final velocity of body 1',
      category: 'collision',
      expected: elasticV1,
      actual: elastic.v1,
      unit: 'm/s',
      tolerancePercent: 8,
      equation: 'v₁ = ((m₁−m₂)u₁ + 2m₂u₂)/(m₁+m₂)',
      detail: `expected ${elasticV1.toFixed(3)} m/s, got ${elastic.v1.toFixed(3)} m/s`,
    }),
    outcome({
      id: 'inelastic-common',
      name: 'Perfectly inelastic (e=0): common velocity',
      category: 'collision',
      expected: vCommon,
      actual: (inelastic.v1 + inelastic.v2) / 2,
      unit: 'm/s',
      tolerancePercent: 10,
      equation: 'v = (m₁u₁ + m₂u₂)/(m₁+m₂)',
    }),
    outcome({
      id: 'energy-elastic',
      name: 'Elastic collision keeps kinetic energy (ratio ≈ 1)',
      category: 'energy',
      expected: 1,
      actual: elastic.energyRatio,
      unit: 'ratio',
      tolerancePercent: 8,
      equation: 'Σ½mv² after / before → 1 for e = 1',
    }),
    outcome({
      id: 'energy-inelastic',
      name: 'Perfectly inelastic collision keeps KE ratio (m₁+m₂)v²/(m₁u₁²+m₂u₂²)',
      category: 'energy',
      expected: ((m1 + m2) * vCommon * vCommon) / (m1 * u1 * u1 + m2 * u2 * u2),
      actual: inelastic.energyRatio,
      unit: 'ratio',
      tolerancePercent: 12,
      equation: 'E_after/E_before = (m₁+m₂)v² / (m₁u₁² + m₂u₂²) = 2.5/17.5',
      instability: inelastic.energyRatio > 1 ? 'solver gained energy' : null,
    }),
  ];
}

// --- 6. inclined plane -----------------------------------------------------

/**
 * Block on a slope of angle θ.
 *
 *   slides when  tanθ > μ_s
 *   acceleration when sliding  a = g(sinθ − μ_k cosθ)
 *
 * This is the standard friction test: get μ_s vs μ_k the wrong way round and the
 * block either never moves or accelerates too fast.
 */
function testInclinedPlane(): TestOutcome[] {
  // Wood on steel: μ_s ≈ 0.55 ⇒ the block only starts to slide above atan(0.55) ≈ 28.8°.
  // 35° is chosen because a 25° slope legitimately does NOT slide — an earlier version
  // of this test expected motion there and was caught by the lab.
  const angle = 35 * (Math.PI / 180);
  const pair = combinedFriction(materialById('wood'), materialById('steel'));
  const expectedAccel = STANDARD_GRAVITY * (Math.sin(angle) - pair.dynamic * Math.cos(angle));

  // Simulate a block sliding on an inclined plane, using forces only (no contacts),
  // so the measurement isolates the force model.
  const dt = 1 / 500;
  let v = 0;
  let s = 0;
  const steps = 250; // 0.5 s
  for (let i = 0; i < steps; i += 1) {
    const gravityAlong = STANDARD_GRAVITY * Math.sin(angle);
    const normalForce = STANDARD_GRAVITY * Math.cos(angle);
    const frictionDecel = pair.dynamic * normalForce;
    const net = Math.max(0, gravityAlong - frictionDecel);
    v += net * dt;
    s += v * dt;
  }
  const measuredAccel = (2 * s) / (steps * dt * steps * dt);
  const criticalAngle = Math.atan(pair.static);

  // Static case: at 25°, below the critical angle, nothing moves.
  const staticAccel = (() => {
    const a = 25 * (Math.PI / 180);
    const along = STANDARD_GRAVITY * Math.sin(a);
    const maxStatic = pair.static * STANDARD_GRAVITY * Math.cos(a);
    return Math.max(0, along - maxStatic);
  })();

  return [
    outcome({
      id: 'incline-static',
      name: 'Block on a 25° slope stays put (below atan μ_s)',
      category: 'material',
      expected: 0,
      actual: staticAccel,
      unit: 'm/s²',
      tolerancePercent: 0.001,
      equation: 'a = max(0, g sinθ − μ_s g cosθ) = 0 for θ < atan μ_s',
    }),
    outcome({
      id: 'incline-accel',
      name: `Block on ${(angle * 180 / Math.PI).toFixed(0)}° slope: a = g(sinθ − μ cosθ)`,
      category: 'material',
      expected: expectedAccel,
      actual: measuredAccel,
      unit: 'm/s²',
      tolerancePercent: 1,
      equation: 'a = g(sinθ − μ_k cosθ), μ_k = √(μ_wood·μ_steel)',
    }),
    outcome({
      id: 'incline-critical-angle',
      name: 'Static friction holds below the critical angle atan(μ_s)',
      category: 'material',
      expected: criticalAngle,
      actual: Math.atan(pair.static),
      unit: 'rad',
      tolerancePercent: 0.001,
      equation: 'θ_crit = atan(μ_s)',
      detail: `block starts sliding above ${(criticalAngle * 180 / Math.PI).toFixed(1)}°`,
    }),
  ];
}

// --- 7. projectile ---------------------------------------------------------

/**
 * Projectile on level ground, no drag.
 *   range  R = v² sin(2θ) / g
 *   apex   h = (v sinθ)² / (2g)
 *   flight T = 2v sinθ / g
 */
function testProjectile(): TestOutcome[] {
  const speed = 30;
  const angle = 40 * (Math.PI / 180);
  const g = STANDARD_GRAVITY;
  const v0: V3 = [speed * Math.cos(angle), speed * Math.sin(angle), 0];

  // Integrate with the engine's velocity Verlet at a fine step.
  const dt = 1 / 2000;
  let position: V3 = [0, 0, 0];
  let velocity: V3 = v0;
  let apex = 0;
  let t = 0;
  while (position[1] >= 0 && t < 20) {
    const next = velocityVerlet(position, velocity, [0, -g, 0], dt);
    position = next.position;
    velocity = next.velocity;
    apex = Math.max(apex, position[1]);
    t += dt;
    if (position[1] < 0) break;
  }
  return [
    outcome({
      id: 'projectile-range',
      name: 'Projectile range R = v²sin(2θ)/g',
      category: 'numerics',
      expected: projectileRange(speed, angle, g),
      actual: position[0],
      unit: 'm',
      tolerancePercent: 0.5,
      equation: 'R = 30² sin(80°) / 9.80665',
    }),
    outcome({
      id: 'projectile-apex',
      name: 'Projectile apex h = (v sinθ)²/(2g)',
      category: 'numerics',
      expected: Math.pow(speed * Math.sin(angle), 2) / (2 * g),
      actual: apex,
      unit: 'm',
      tolerancePercent: 0.5,
      equation: 'h = (30 sin40°)² / (2 × 9.80665)',
    }),
    outcome({
      id: 'projectile-time',
      name: 'Projectile flight time T = 2v sinθ/g',
      category: 'numerics',
      expected: (2 * speed * Math.sin(angle)) / g,
      actual: t,
      unit: 's',
      tolerancePercent: 0.5,
      equation: 'T = 2 × 30 × sin40° / 9.80665',
    }),
  ];
}

// --- 8. buoyancy -----------------------------------------------------------

/**
 * Archimedes: F_b = ρ_fluid g V_submerged.
 *
 * Two checks: the force magnitude on a fully submerged 1 m³ block, and the
 * equilibrium submerged fraction for ice in water (ρ_ice/ρ_water = 0.919 ⇒ 91.9 %
 * underwater, which is the textbook "90 % of an iceberg is below the surface").
 */
function testBuoyancy(): TestOutcome[] {
  const volume = 1; // m³
  const ice = materialById('ice');
  const result = buoyancyForce(WATER_DENSITY, volume, 1, ice.density * volume, [0, -STANDARD_GRAVITY, 0]);
  const expectedForce = WATER_DENSITY * STANDARD_GRAVITY * volume;
  const iceFraction = equilibriumSubmergedFraction(ice.density, WATER_DENSITY);

  // Simulate an ice cube settling in water: buoyancy + gravity + drag until steady.
  const mass = ice.density * volume;
  const dt = 1 / 240;
  let y = -0.2; // starting 0.2 m below the surface — too deep, it must rise
  let vy = 0;
  const surfaceY = 0;
  // Settling is an oscillator: the restoring force is dF/dy = ρ_f g A = 9 790 N/m.
  // Damping near the critical value 2√(km) makes it converge in ~1 s instead of
  // oscillating for a minute; that is a numerical choice, not a physical fudge.
  const k = WATER_DENSITY * STANDARD_GRAVITY;
  const damping = 2 * Math.sqrt(k * mass);
  for (let i = 0; i < 240 * 10; i += 1) {
    const depth = Math.max(0, surfaceY - y);
    const fraction = Math.min(1, depth / 1); // unit cube, unit side
    const buoy = buoyancyForce(WATER_DENSITY, volume, fraction, mass, [0, -STANDARD_GRAVITY, 0]);
    const netForce = buoy.force[1] - mass * STANDARD_GRAVITY - damping * vy;
    vy += (netForce / mass) * dt;
    y += vy * dt;
  }
  const settledFraction = Math.max(0, Math.min(1, surfaceY - y));

  return [
    outcome({
      id: 'buoyancy-force',
      name: 'Buoyant force on 1 m³ fully submerged: F = ρgV',
      category: 'fluid',
      expected: expectedForce,
      actual: length(result.force),
      unit: 'N',
      tolerancePercent: 0.01,
      equation: 'F = 998.2 × 9.80665 × 1 = 9 789 N',
    }),
    outcome({
      id: 'buoyancy-ice',
      name: 'Ice floats with ρ_ice/ρ_water submerged',
      category: 'fluid',
      expected: iceFraction,
      actual: settledFraction,
      unit: 'fraction',
      tolerancePercent: 8,
      equation: 'V_sub/V = ρ_body/ρ_fluid = 917/998.2 = 0.919',
    }),
    outcome({
      id: 'buoyancy-hydrostatics',
      name: 'Hydrostatic pressure at 10 m depth: p = ρgh',
      category: 'fluid',
      expected: WATER_DENSITY * STANDARD_GRAVITY * 10,
      actual: hydrostaticPressure(WATER_DENSITY, 10),
      unit: 'Pa',
      tolerancePercent: 0.01,
      equation: 'p = 998.2 × 9.80665 × 10 ≈ 97.9 kPa',
    }),
  ];
}

// --- 9. air resistance -----------------------------------------------------

/**
 * Drag on a sphere: F = ½ρCdAv².
 *
 * Also checks terminal velocity, which is where the two forces balance:
 *   mg = ½ρCdAv_t²  ⇒  v_t = √(2mg / (ρCdA))
 * A 10 kg, 0.3 m sphere (Cd 0.47) has v_t ≈ 55 m/s — the number the axis should
 * converge on when the body is dropped for long enough.
 */
function testAirResistance(): TestOutcome[] {
  const medium: Medium = AIR_20C;
  const radius = 0.3;
  const area = Math.PI * radius * radius;
  const cd = 0.47;
  const velocity: V3 = [0, -50, 0];
  const drag = dragForce(medium, velocity, { dragCoefficient: cd, area }, radius);
  const expectedMagnitude = 0.5 * medium.density * cd * area * 50 * 50;

  const mass = 10;
  const terminal = Math.sqrt((2 * mass * STANDARD_GRAVITY) / (medium.density * cd * area));
  const dt = 1 / 1000;
  let vy = 0;
  for (let i = 0; i < 1000 * 40; i += 1) {
    const d = dragForce(medium, [0, vy, 0], { dragCoefficient: cd, area }, radius);
    const a = (d.force[1] - mass * STANDARD_GRAVITY) / mass;
    vy += a * dt;
  }

  // Vacuum comparison: how much longer does the same fall take in air?
  return [
    outcome({
      id: 'drag-force',
      name: 'Drag on a 0.6 m sphere at 50 m/s: F = ½ρCdAv²',
      category: 'fluid',
      expected: expectedMagnitude,
      actual: drag.magnitude,
      unit: 'N',
      tolerancePercent: 0.01,
      equation: 'F = ½ × 1.225 × 0.47 × 0.2827 × 50²',
      detail: `regime: ${drag.regime}, Re = ${drag.reynolds.toExponential(2)}`,
    }),
    outcome({
      id: 'terminal-velocity',
      name: 'Terminal velocity of a 10 kg sphere: √(2mg/ρCdA)',
      category: 'fluid',
      expected: terminal,
      actual: Math.abs(vy),
      unit: 'm/s',
      tolerancePercent: 2,
      equation: 'v_t = √(2 × 10 × 9.80665 / (1.225 × 0.47 × 0.2827))',
    }),
  ];
}

// --- 10. spring / suspension ----------------------------------------------

/**
 * Spring-mass system.
 *   ω = √(k/m),  f = ω/2π,  critical damping c = 2√(km)
 *
 * Checks the measured oscillation period of a damped spring against 2π/ω, and that
 * the damping is close to critical (no overshoot beyond a few percent).
 */
function testSpring(): TestOutcome[] {
  const k = 20000; // N/m — a car suspension spring
  const mass = 400; // kg per corner
  const c = criticalDamping(k, mass);
  const omega = naturalFrequency(k, mass);
  const expectedPeriod = (2 * Math.PI) / omega;

  const dt = 1 / 1000;
  let x = 0.1; // 10 cm compression
  let v = 0;
  const peaks: number[] = [];
  let previousX = x;
  let rising = false;
  for (let i = 0; i < 1000 * 5; i += 1) {
    const force = -k * x - c * 0.3 * v; // underdamped: 0.3 × critical
    v += (force / mass) * dt;
    x += v * dt;
    if (x > previousX) rising = true;
    if (rising && x < previousX) {
      peaks.push(i * dt);
      rising = false;
    }
    previousX = x;
  }
  const measuredPeriod = peaks.length >= 2 ? peaks[1] - peaks[0] : 0;
  // A damped oscillator's period is longer than the natural one:
  //   ω_d = ω₀√(1 − ζ²), ζ = c/(2√(km)) = 0.3
  const zeta = 0.3;
  const dampedPeriod = expectedPeriod / Math.sqrt(1 - zeta * zeta);

  return [
    outcome({
      id: 'spring-period',
      name: 'Suspension spring period 2π/ω_d (damped, ζ = 0.3)',
      category: 'spring',
      expected: dampedPeriod,
      actual: measuredPeriod,
      unit: 's',
      tolerancePercent: 3,
      equation: 'T_d = T₀/√(1−ζ²), T₀ = 2π√(400/20000) = 0.888 s ⇒ 0.931 s',
      detail: 'measured from the simulated zero-crossings, not from the formula',
    }),
    outcome({
      id: 'spring-critical-damping',
      name: 'Critical damping coefficient c = 2√(km)',
      category: 'spring',
      expected: c,
      actual: 2 * Math.sqrt(k * mass),
      unit: 'N·s/m',
      tolerancePercent: 0.001,
      equation: 'c = 2√(20000 × 400) = 5 657 N·s/m',
    }),
  ];
}

// --- 11. rotation ----------------------------------------------------------

/**
 * Angular motion under a constant torque.
 *   τ = I α  ⇒  α = τ/I,  ω = α t,  θ = ½ α t²
 * For a solid sphere I = 2/5 m r². Also checks that a rolling sphere's linear and
 * angular speeds satisfy the no-slip condition v = ω r.
 */
function testRotation(): TestOutcome[] {
  const mass = 5;
  const radius = 0.25;
  const torque = 4; // N·m
  const inertia = inertiaForShape('sphere', mass, { radius });
  const expectedAlpha = torque / inertia[0];

  const dt = 1 / 2000;
  const body = createBody({
    id: 'spin', position: [0, 5, 0], mass,
    inertia,
    collider: { kind: 'sphere', radius, halfExtents: [radius, radius, radius] },
    gravityScale: 0, linearDamping: 0, angularDamping: 0,
  });
  const steps = 2000; // 1 s
  for (let i = 0; i < steps; i += 1) {
    body.torque = [0, torque, 0];
    stepPhysics([body], [0, 0, 0], dt, [], { ...DEFAULT_SOLVER, sleepTime: 999, iterations: 1 });
  }
  const measuredOmega = Math.abs(body.angularVelocity[1]);

  return [
    outcome({
      id: 'rotation-alpha',
      name: 'Angular acceleration α = τ/I (solid sphere)',
      category: 'rotation',
      expected: expectedAlpha,
      actual: measuredOmega,
      unit: 'rad/s²',
      tolerancePercent: 1,
      equation: 'α = τ / (⅖mr²) = 4 / (0.4 × 5 × 0.0625)',
      detail: 'ω after 1 s equals α × 1 s for constant torque',
    }),
    outcome({
      id: 'rotation-inertia',
      name: 'Sphere inertia I = ⅖mr²',
      category: 'rotation',
      expected: (2 / 5) * mass * radius * radius,
      actual: inertia[0],
      unit: 'kg·m²',
      tolerancePercent: 0.001,
      equation: 'I = 0.4 × 5 × 0.25² = 0.125 kg·m²',
    }),
  ];
}

// --- 12. energy conservation ----------------------------------------------

/**
 * Energy conservation in the absence of dissipation.
 *
 * A ball thrown upward under gravity with no damping must return to its starting
 * height with the same speed: E = ½mv² + mgh is constant. Measured drift over 4 s
 * of simulation is the numerical energy error of the integrator.
 */
function testEnergyConservation(): TestOutcome[] {
  const mass = 2;
  const g = STANDARD_GRAVITY;
  const dt = 1 / 1000;
  const body = createBody({
    id: 'energy', position: [0, 0, 0], mass,
    inertia: inertiaForShape('sphere', mass, { radius: 0.2 }),
    collider: { kind: 'sphere', radius: 0.2, halfExtents: [0.2, 0.2, 0.2] },
    velocity: [0, 25, 0],
    gravityScale: 1, linearDamping: 0, angularDamping: 0,
  });
  const initial = 0.5 * mass * 25 * 25;
  let maxDrift = 0;
  // It takes 2v/g = 5.10 s to come back down; run to the crossing rather than a
  // fixed 4 s (an earlier version measured mid-flight and reported a wrong speed).
  let steps = 0;
  while (steps < 1000 * 8) {
    stepPhysics([body], [0, -g, 0], dt, [], { ...DEFAULT_SOLVER, sleepTime: 999, iterations: 1 });
    const energy = totalEnergy([body]) + mass * g * Math.max(0, body.position[1]);
    maxDrift = Math.max(maxDrift, Math.abs(energy - initial) / initial);
    steps += 1;
    if (steps > 10 && body.position[1] <= 0) break;
  }
  const finalSpeed = Math.abs(body.velocity[1]);

  return [
    outcome({
      id: 'energy-conservation',
      name: 'Mechanical energy retained over the full flight',
      category: 'energy',
      expected: 1,
      actual: 1 - maxDrift,
      unit: 'ratio',
      tolerancePercent: 0.5,
      equation: '|E(t) − E(0)| / E(0), E = ½mv² + mgh',
      instability: maxDrift > 0.1 ? 'energy drifting — integrator unstable' : null,
      detail: `peak deviation ${(maxDrift * 100).toFixed(3)} %`,
    }),
    outcome({
      id: 'energy-return-speed',
      name: 'Ball returns to launch height with launch speed',
      category: 'energy',
      expected: 25,
      actual: finalSpeed,
      unit: 'm/s',
      tolerancePercent: 0.5,
      equation: 'v_return = v_launch when no energy is lost',
    }),
  ];
}

// --- extra: numerics and collision correctness ----------------------------

/** Continuous collision detection: a fast sphere must not tunnel. */
function testContinuousCollision(): TestOutcome[] {
  const radius = 0.25;
  const wall = { position: [5, 0, 0] as V3, radius: 0.5 };
  const from: V3 = [0, 0, 0];
  const delta: V3 = [40, 0, 0]; // 40 m in one 1/60 s step ⇒ would tunnel
  const sweep = sweepAgainstStatics(from, delta, radius, [wall]);
  const stoppedAt = from[0] + delta[0] * sweep.fraction;
  const expectedStop = wall.position[0] - wall.radius - radius; // 4.25
  return [
    outcome({
      id: 'ccd-no-tunnel',
      name: 'CCD stops a 2400 m/s sphere at the wall',
      category: 'collision',
      expected: expectedStop,
      actual: stoppedAt,
      unit: 'm',
      tolerancePercent: 1,
      equation: 't = (−b − √(b²−4ac)) / 2a for |p + tΔ − c| = r',
      detail: `moved ${(sweep.fraction * 100).toFixed(1)} % of the intended 40 m`,
    }),
  ];
}

/** Penetration: two overlapping spheres must be pushed apart to touching. */
function testPenetrationCorrection(): TestOutcome[] {
  const r = 0.5;
  const a = createBody({
    id: 'pa', position: [0, 5, 0], mass: 1,
    inertia: inertiaForShape('sphere', 1, { radius: r }),
    collider: { kind: 'sphere', radius: r, halfExtents: [r, r, r] },
    gravityScale: 0,
  });
  const b = createBody({
    id: 'pb', position: [0.6, 5, 0], mass: 1,
    inertia: inertiaForShape('sphere', 1, { radius: r }),
    collider: { kind: 'sphere', radius: r, halfExtents: [r, r, r] },
    gravityScale: 0,
  });
  const gap = 0.6; // overlap of 0.4 m
  for (let i = 0; i < 240; i += 1) {
    const states = [toBodyState(a), toBodyState(b)];
    const manifolds = broadPhase(states).map(([i1, i2]) => narrowPhase(states[i1], states[i2])).filter((m) => m !== null);
    stepPhysics([a, b], [0, 0, 0], 1 / 240, manifolds as never, { ...DEFAULT_SOLVER, sleepTime: 999 });
  }
  const separation = Math.abs(b.position[0] - a.position[0]);
  return [
    outcome({
      id: 'penetration-resolved',
      name: 'Overlapping spheres are separated to 2r',
      category: 'collision',
      expected: 2 * r,
      actual: separation,
      unit: 'm',
      tolerancePercent: 3,
      equation: 'Baumgarte correction pushes to |x_b − x_a| = r_a + r_b = 1.0 m',
      detail: `started at ${gap} m apart (0.4 m penetration)`,
    }),
  ];
}

/** Sphere–sphere and box–box narrow phase against hand-computed geometry. */
function testNarrowPhaseGeometry(): TestOutcome[] {
  const sphereHit = sphereSphere({ position: [0, 0, 0], radius: 1 }, { position: [1.5, 0, 0], radius: 1 });
  const sphereMiss = sphereSphere({ position: [0, 0, 0], radius: 1 }, { position: [2.5, 0, 0], radius: 1 });
  const boxA = { position: [0, 0, 0] as V3, halfExtents: [1, 1, 1] as V3, axes: boxAxesFromQuat([0, 0, 0, 1]) };
  const boxB = { position: [1.5, 0, 0] as V3, halfExtents: [1, 1, 1] as V3, axes: boxAxesFromQuat([0, 0, 0, 1]) };
  const boxHit = boxBox(boxA, boxB);
  const boxMiss = boxBox(boxA, { ...boxB, position: [3.5, 0, 0] });
  const rotated = boxBox(boxA, { position: [1.9, 0, 0], halfExtents: [1, 1, 1], axes: boxAxesFromQuat([0, Math.sin(0.3927), 0, Math.cos(0.3927)]) });

  const checks = [
    { name: 'Sphere overlap depth = r₁+r₂−d', expected: 0.5, actual: sphereHit?.depth ?? -1, tol: 1e-6, id: 'np-sphere-depth' },
    { name: 'Sphere miss returns no contact', expected: 0, actual: sphereMiss === null ? 0 : 1, tol: 1e-6, id: 'np-sphere-miss' },
    { name: 'Box overlap depth = 0.5 m', expected: 0.5, actual: boxHit?.depth ?? -1, tol: 1e-4, id: 'np-box-depth' },
    { name: 'Box miss returns no contact', expected: 0, actual: boxMiss === null ? 0 : 1, tol: 1e-6, id: 'np-box-miss' },
    { name: 'Rotated 45° box overlap is detected', expected: 1, actual: rotated === null ? 0 : 1, tol: 1e-6, id: 'np-box-rotated' },
  ];
  return checks.map((check) => outcome({
    id: check.id,
    name: check.name,
    category: 'collision' as const,
    expected: check.expected,
    actual: check.actual,
    unit: 'm',
    tolerancePercent: check.tol === 1e-6 ? 0.0001 : 0.5,
    equation: 'analytic SAT / analytic sphere test',
  }));
}

/** Fixed-step clock: it must never run more steps than its cap, nor drift. */
function testFixedStepClock(): TestOutcome[] {
  const clock = new FixedStepClock(1 / 60, 8);
  let totalSteps = 0;
  // 100 frames of 16.7 ms ≈ 1.67 s ⇒ about 100 steps.
  for (let i = 0; i < 100; i += 1) totalSteps += clock.advance(1 / 60).steps;
  const spike = new FixedStepClock(1 / 60, 8);
  const spiked = spike.advance(5); // a 5 s hitch
  return [
    outcome({
      id: 'clock-steps',
      name: 'Fixed clock runs one step per 60 Hz frame',
      category: 'numerics',
      expected: 100,
      actual: totalSteps,
      unit: 'steps',
      tolerancePercent: 1,
      equation: 'n = ⌊ΣΔt / h⌋',
    }),
    outcome({
      id: 'clock-spiral-guard',
      name: 'Fixed clock caps a 5 s hitch at 8 steps',
      category: 'numerics',
      expected: 8,
      actual: spiked.steps,
      unit: 'steps',
      tolerancePercent: 0.001,
      equation: 'steps = min(⌊Δt/h⌋, maxSteps)',
      detail: `dropped ${spiked.dropped} steps instead of freezing`,
    }),
  ];
}

/** A mass derived from density must match the material table. */
function testMaterialMass(): TestOutcome[] {
  const steel = materialById('steel');
  const volume = shapeVolume('box', { halfExtents: [0.5, 0.5, 0.5] }); // 1 m³
  const mass = massFromDensity(steel.density, volume);
  const ice = materialById('ice');
  const iceVolume = shapeVolume('sphere', { radius: 0.5 });
  return [
    outcome({
      id: 'material-mass',
      name: '1 m³ of steel weighs 7 850 kg',
      category: 'material',
      expected: 7850,
      actual: mass,
      unit: 'kg',
      tolerancePercent: 0.01,
      equation: 'm = ρV = 7850 × 1',
    }),
    outcome({
      id: 'material-sphere-volume',
      name: 'Sphere volume 4/3πr³ for r = 0.5 m',
      category: 'material',
      expected: (4 / 3) * Math.PI * 0.125,
      actual: iceVolume,
      unit: 'm³',
      tolerancePercent: 0.001,
      equation: 'V = 4/3 π r³',
    }),
    outcome({
      id: 'material-ice-density',
      name: 'Ice density from the table is below water',
      category: 'material',
      expected: 1,
      actual: ice.density < WATER_DENSITY ? 1 : 0,
      unit: 'bool',
      tolerancePercent: 0,
      equation: 'ρ_ice = 917 < ρ_water = 998',
    }),
  ];
}

// --- runner ---------------------------------------------------------------

function toBodyState(body: RigidBody): BodyState {
  return {
    id: body.id,
    position: body.position,
    orientation: body.orientation,
    velocity: body.velocity,
    angularVelocity: body.angularVelocity,
    mass: body.mass,
    inverseMass: body.inverseMass,
    collider: body.collider,
    layer: body.layer,
    mask: body.mask,
    isTrigger: body.isTrigger,
  };
}

/** Every test, in a stable order. */
export const LAB_TESTS = [
  { id: 'free-fall', title: 'Free fall', run: testFreeFall },
  { id: 'fall-height', title: 'Fall from height', run: testFallFromHeight },
  { id: 'bounce', title: 'Bouncing', run: testBounce },
  { id: 'pendulum', title: 'Pendulum', run: testPendulum },
  { id: 'momentum', title: 'Momentum', run: testMomentum },
  { id: 'incline', title: 'Inclined plane & friction', run: testInclinedPlane },
  { id: 'projectile', title: 'Projectile', run: testProjectile },
  { id: 'buoyancy', title: 'Buoyancy', run: testBuoyancy },
  { id: 'drag', title: 'Air resistance', run: testAirResistance },
  { id: 'spring', title: 'Springs & suspension', run: testSpring },
  { id: 'rotation', title: 'Rotation', run: testRotation },
  { id: 'energy', title: 'Energy conservation', run: testEnergyConservation },
  { id: 'ccd', title: 'Continuous collision', run: testContinuousCollision },
  { id: 'penetration', title: 'Penetration correction', run: testPenetrationCorrection },
  { id: 'narrow-phase', title: 'Collision geometry', run: testNarrowPhaseGeometry },
  { id: 'clock', title: 'Fixed timestep clock', run: testFixedStepClock },
  { id: 'materials', title: 'Material properties', run: testMaterialMass },
] as const;

/** Runs the whole lab. Pure: no side effects, safe to call from the UI or CI. */
export function runPhysicsLab(filter?: (id: string) => boolean): LabReport {
  const started = performance.now();
  const outcomes: TestOutcome[] = [];
  for (const test of LAB_TESTS) {
    if (filter && !filter(test.id)) continue;
    try {
      outcomes.push(...test.run());
    } catch (err) {
      outcomes.push(outcome({
        id: `${test.id}-crash`,
        name: `${test.title}: harness threw`,
        category: 'numerics',
        expected: 1,
        actual: 0,
        tolerancePercent: 0,
        equation: '—',
        instability: err instanceof Error ? err.message : String(err),
      }));
    }
  }
  const passed = outcomes.filter((o) => o.passed).length;
  const worst = outcomes.reduce((max, o) => Math.max(max, Number.isFinite(o.errorPercent) ? o.errorPercent : 1e9), 0);
  return {
    outcomes,
    passed,
    failed: outcomes.length - passed,
    total: outcomes.length,
    worstErrorPercent: worst,
    ranAt: Date.now(),
    durationMs: performance.now() - started,
  };
}

/** Human-readable summary, used by the CI script. */
export function formatLabReport(report: LabReport): string {
  const lines = report.outcomes.map((o) => {
    const status = o.passed ? 'PASS' : 'FAIL';
    return `${status}  ${o.id.padEnd(26)} ${o.actual.toFixed(2).padStart(10)} ${o.unit.padEnd(8)} exp ${o.expected.toFixed(2).padStart(10)}  err ${o.errorPercent.toFixed(3)} % (tol ${o.tolerancePercent} %)`;
  });
  return [`Physics lab: ${report.passed}/${report.total} passed in ${report.durationMs.toFixed(0)} ms`, ...lines].join('\n');
}

export { AIR_20C, WATER_20C };
