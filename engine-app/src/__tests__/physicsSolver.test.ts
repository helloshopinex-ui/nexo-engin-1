import { describe, expect, it } from 'vitest';
import {
  createBody, inertiaForShape, stepPhysics, applyForce, applyForceAtPoint, applyImpulseAtPoint,
  totalEnergy, totalLinearMomentum, wakeNearby, stepAndAudit, DEFAULT_SOLVER, SOLVER_PROFILES, type RigidBody,
} from '../engine/physics/solver';
import {
  broadPhase, narrowPhase, sphereSphere, sphereBox, boxBox, boxAxesFromQuat, capsuleCapsule,
  sphereTimeOfImpact, sweepAgainstStatics, SpatialHash, colliderAabb, aabbOverlap, layerMatches,
  sweepDistance, type BodyState,
} from '../engine/physics/collision';
import { STANDARD_GRAVITY } from '../engine/physics/constants';
import { dot, length, type V3 } from '../engine/physics/math';

function toState(body: RigidBody): BodyState {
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

function sphere(id: string, pos: V3, radius: number, mass: number, extra: Partial<Parameters<typeof createBody>[0]> = {}): RigidBody {
  return createBody({
    id, position: pos, mass,
    inertia: inertiaForShape('sphere', mass, { radius }),
    collider: { kind: 'sphere', radius, halfExtents: [radius, radius, radius] },
    ...extra,
  });
}

/** Runs a set of bodies for a number of steps using the real broad+narrow phase. */
function simulate(bodies: RigidBody[], gravity: V3, dt: number, steps: number, settings = DEFAULT_SOLVER): void {
  for (let i = 0; i < steps; i += 1) {
    const states = bodies.map(toState);
    const manifolds = broadPhase(states)
      .map(([a, b]) => narrowPhase(states[a], states[b]))
      .filter((m) => m !== null);
    stepPhysics(bodies, gravity, dt, manifolds as never, settings);
  }
}

describe('rigid body inertias', () => {
  it('matches the textbook formulas', () => {
    expect(inertiaForShape('sphere', 2, { radius: 0.5 })[0]).toBeCloseTo((2 / 5) * 2 * 0.25, 10);
    // Solid box 1×2×3 (half extents 0.5, 1, 1.5)
    const box = inertiaForShape('box', 6, { halfExtents: [0.5, 1, 1.5] });
    expect(box[0]).toBeCloseTo((1 / 12) * 6 * (4 + 9), 10); // (y²+z²)
    expect(box[1]).toBeCloseTo((1 / 12) * 6 * (1 + 9), 10); // (x²+z²)
    expect(box[2]).toBeCloseTo((1 / 12) * 6 * (1 + 4), 10); // (x²+y²)
  });

  it('a static body has zero inverse mass and never moves', () => {
    const wall = sphere('wall', [0, 0, 0], 1, 100, { static: true });
    expect(wall.inverseMass).toBe(0);
    simulate([wall], [0, -STANDARD_GRAVITY, 0], 1 / 60, 60);
    expect(wall.position).toEqual([0, 0, 0]);
  });
});

describe('forces and impulses', () => {
  it('F = ma: a constant force produces the expected acceleration', () => {
    const body = sphere('b', [0, 0, 0], 0.5, 2, { gravityScale: 0, linearDamping: 0, angularDamping: 0 });
    const dt = 1 / 240;
    for (let i = 0; i < 240; i += 1) {
      applyForce(body, [10, 0, 0]); // 10 N on 2 kg ⇒ 5 m/s²
      stepPhysics([body], [0, 0, 0], dt, [], { ...DEFAULT_SOLVER, sleepTime: 999 });
    }
    expect(body.velocity[0]).toBeCloseTo(5, 1); // after 1 s
  });

  it('an impulse changes velocity by J/m', () => {
    const body = sphere('b', [0, 0, 0], 0.5, 4, { gravityScale: 0 });
    body.pendingImpulse = [8, 0, 0];
    stepPhysics([body], [0, 0, 0], 1 / 60, [], { ...DEFAULT_SOLVER, sleepTime: 999 });
    expect(body.velocity[0]).toBeCloseTo(2, 6);
  });

  it('an off-centre impulse produces the right angular velocity', () => {
    const body = sphere('b', [0, 0, 0], 0.5, 2, { gravityScale: 0 });
    const inertia = (2 / 5) * 2 * 0.25; // 0.2
    // Impulse +Z at a point offset +X ⇒ torque about Y.
    applyImpulseAtPoint(body, [0, 0, 1], [0.5, 0, 0]);
    // τ = r × J = (0.5,0,0)×(0,0,1) = (0,−0.5,0); Δω = τ/I = −0.5/0.2 = −2.5 rad/s
    expect(body.angularVelocity[1]).toBeCloseTo(-0.5 / inertia, 4);
    expect(length(body.velocity)).toBeCloseTo(0.5, 6);
  });

  it('a force at the centre of mass produces no torque', () => {
    const body = sphere('b', [1, 2, 3], 0.5, 2, { gravityScale: 0 });
    applyForceAtPoint(body, [5, 0, 0], [1, 2, 3]);
    expect(length(body.torque)).toBeCloseTo(0, 10);
  });

  it('gravity accelerates all masses equally (the equivalence principle)', () => {
    const light = sphere('light', [0, 100, 0], 0.5, 1, { linearDamping: 0 });
    const heavy = sphere('heavy', [10, 100, 0], 0.5, 1000, { linearDamping: 0 });
    simulate([light, heavy], [0, -STANDARD_GRAVITY, 0], 1 / 240, 240, { ...DEFAULT_SOLVER, iterations: 1, sleepTime: 999 });
    expect(light.velocity[1]).toBeCloseTo(heavy.velocity[1], 6);
    expect(light.position[1]).toBeCloseTo(heavy.position[1], 6);
  });
});

describe('collision detection', () => {
  it('sphere–sphere depth and normal are exact', () => {
    const hit = sphereSphere({ position: [0, 0, 0], radius: 1 }, { position: [1.2, 0, 0], radius: 1 })!;
    expect(hit.depth).toBeCloseTo(0.8, 10);
    expect(hit.normal).toEqual([1, 0, 0]);
    expect(sphereSphere({ position: [0, 0, 0], radius: 1 }, { position: [2.1, 0, 0], radius: 1 })).toBeNull();
  });

  it('sphere–box detects face, corner and inside cases', () => {
    const face = sphereBox([0, 0, 1.2], 0.5, [0, 0, 0], [1, 1, 1]);
    expect(face?.depth).toBeCloseTo(0.3, 10);
    const far = sphereBox([0, 0, 3], 0.5, [0, 0, 0], [1, 1, 1]);
    expect(far).toBeNull();
    // A sphere at the corner: depth is measured along the diagonal.
    const corner = sphereBox([1.1, 1.1, 0], 0.5, [0, 0, 0], [1, 1, 1]);
    expect(corner).not.toBeNull();
    expect(corner!.depth).toBeCloseTo(0.5 - Math.sqrt(0.02), 6);
    // Deep inside: the shallowest axis is the exit direction.
    const inside = sphereBox([0, 0.85, 0], 0.2, [0, 0, 0], [1, 1, 1]);
    expect(inside).not.toBeNull();
    expect(Math.abs(inside!.normal[1])).toBeCloseTo(1, 6);
  });

  it('box–box SAT finds the minimum penetration axis', () => {
    const a = { position: [0, 0, 0] as V3, halfExtents: [1, 1, 1] as V3, axes: boxAxesFromQuat([0, 0, 0, 1]) };
    const b = { position: [0, 1.9, 0] as V3, halfExtents: [1, 1, 1] as V3, axes: boxAxesFromQuat([0, 0, 0, 1]) };
    const hit = boxBox(a, b)!;
    expect(hit.depth).toBeCloseTo(0.1, 6);
    expect(Math.abs(hit.normal[1])).toBeCloseTo(1, 6);
    expect(boxBox(a, { ...b, position: [0, 2.1, 0] })).toBeNull();
  });

  it('a rotated box collides where an axis-aligned test would miss', () => {
    const a = { position: [0, 0, 0] as V3, halfExtents: [0.5, 0.5, 0.5] as V3, axes: boxAxesFromQuat([0, 0, 0, 1]) };
    // 45° about Y: its diagonal reaches 0.707 along X, so a box at x = 1.15 overlaps.
    const rotated = boxBox(a, {
      position: [1.15, 0, 0], halfExtents: [0.5, 0.5, 0.5],
      axes: boxAxesFromQuat([0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)]),
    });
    expect(rotated).not.toBeNull();
  });

  it('capsule–capsule uses segment distance, not centre distance', () => {
    // Two parallel vertical capsules 0.6 m apart: centres are far but surfaces touch.
    const touching = capsuleCapsule(
      { position: [0, 0, 0], radius: 0.3, halfHeight: 1, axis: [0, 1, 0] },
      { position: [0.6, 0, 0], radius: 0.3, halfHeight: 1, axis: [0, 1, 0] },
    );
    // Exactly tangent is not a penetration; a hair closer must be detected.
    expect(touching).toBeNull();
    const overlapping = capsuleCapsule(
      { position: [0, 0, 0], radius: 0.3, halfHeight: 1, axis: [0, 1, 0] },
      { position: [0.55, 0, 0], radius: 0.3, halfHeight: 1, axis: [0, 1, 0] },
    );
    expect(overlapping).not.toBeNull();
    expect(overlapping!.depth).toBeCloseTo(0.05, 5);
    expect(overlapping!.normal[0]).toBeCloseTo(1, 5);
    const miss = capsuleCapsule(
      { position: [0, 0, 0], radius: 0.3, halfHeight: 1, axis: [0, 1, 0] },
      { position: [0.7, 0, 0], radius: 0.3, halfHeight: 1, axis: [0, 1, 0] },
    );
    expect(miss).toBeNull();
  });

  it('layer masks filter pairs in both directions', () => {
    const a = sphere('a', [0, 0, 0], 1, 1, { layer: 0b0001, mask: 0b0100 });
    const b = sphere('b', [0, 0, 0], 1, 1, { layer: 0b0100, mask: 0b0001 });
    const c = sphere('c', [0, 0, 0], 1, 1, { layer: 0b0010, mask: 0b1111 });
    expect(layerMatches(toState(a), toState(b))).toBe(true);
    expect(layerMatches(toState(a), toState(c))).toBe(false);
    const pairs = broadPhase([toState(a), toState(b), toState(c)]);
    expect(pairs).toEqual([[0, 1]]);
  });

  it('two static bodies are never paired', () => {
    const a = sphere('a', [0, 0, 0], 1, 1, { static: true });
    const b = sphere('b', [0, 0, 0], 1, 1, { static: true });
    expect(broadPhase([toState(a), toState(b)])).toHaveLength(0);
  });

  it('the broad phase cannot miss a pair the narrow phase would find', () => {
    // Random-ish layout: every actual overlap found by brute force must be in the
    // broad-phase output. This is the property that makes the spatial hash safe.
    const bodies: RigidBody[] = [];
    for (let i = 0; i < 40; i += 1) {
      // Deterministic jittered lattice — dense enough that many pairs truly overlap.
      const gx = i % 8;
      const gy = Math.floor(i / 8);
      bodies.push(sphere(`b${i}`, [gx * 0.9 + (i % 3) * 0.15, gy * 0.9, (i % 4) * 0.2], 0.8, 1));
    }
    const states = bodies.map(toState);
    const broad = new Set(broadPhase(states).map(([a, b]) => `${a}-${b}`));
    let bruteForce = 0;
    let aabbOverlaps = 0;
    for (let i = 0; i < states.length; i += 1) {
      for (let j = i + 1; j < states.length; j += 1) {
        const hi = colliderAabb(states[i].position, states[i].collider);
        const hj = colliderAabb(states[j].position, states[j].collider);
        if (!aabbOverlap(hi, hj)) continue; // genuinely apart: no pair is expected
        aabbOverlaps += 1;
        expect(broad.has(`${i}-${j}`)).toBe(true);
        if (narrowPhase(states[i], states[j])) bruteForce += 1;
      }
    }
    // The layout must contain real overlaps for this to prove anything.
    expect(aabbOverlaps).toBeGreaterThan(5);
    expect(bruteForce).toBeGreaterThan(0);
  });

  it('the spatial hash reports each pair once', () => {
    const hash = new SpatialHash(1);
    hash.insert(0, { min: [-1, -1, -1], max: [1, 1, 1] });
    hash.insert(1, { min: [-1, -1, -1], max: [1, 1, 1] });
    expect(hash.pairs()).toEqual([[0, 1]]);
  });

  it('AABB helpers behave', () => {
    const a = colliderAabb([0, 0, 0], { kind: 'sphere', radius: 1, halfExtents: [1, 1, 1] });
    expect(a.min).toEqual([-1, -1, -1]);
    expect(aabbOverlap(a, { min: [0.5, 0.5, 0.5], max: [2, 2, 2] })).toBe(true);
    expect(aabbOverlap(a, { min: [1.5, 0, 0], max: [2, 1, 1] })).toBe(false);
    expect(sweepDistance([10, 0, 0], [0, 0, 0], { kind: 'sphere', radius: 1, halfExtents: [1, 1, 1] }, 0.1)).toBeCloseTo(1, 6);
  });
});

describe('continuous collision detection', () => {
  it('time of impact is exact for a head-on approach', () => {
    const t = sphereTimeOfImpact([0, 0, 0], [10, 0, 0], [5, 0, 0], 1)!;
    // 10 m of travel, contact at 4 m of separation ⇒ t = 0.4
    expect(t).toBeCloseTo(0.4, 6);
  });

  it('returns null when the path misses', () => {
    expect(sphereTimeOfImpact([0, 0, 0], [10, 0, 0], [5, 3, 0], 1)).toBeNull();
    expect(sphereTimeOfImpact([0, 0, 0], [0, 0, 0], [0, 0, 0], 1)).toBeNull();
  });

  it('already-overlapping bodies report impact at t = 0', () => {
    expect(sphereTimeOfImpact([0, 0, 0], [10, 0, 0], [0.1, 0, 0], 1)).toBe(0);
  });

  it('a sweep against many obstacles returns the nearest hit', () => {
    const r = sweepAgainstStatics([0, 0, 0], [100, 0, 0], 0.5, [
      { position: [80, 0, 0], radius: 0.5 },
      { position: [20, 0, 0], radius: 0.5 },
      { position: [20, 5, 0], radius: 0.5 }, // not in the path
    ]);
    expect(r.hit?.position[0]).toBe(20);
    // Contact at 20 − 0.5 − 0.5 = 19 m ⇒ fraction 0.19
    expect(r.fraction).toBeCloseTo(0.19, 6);
  });
});

describe('contact resolution', () => {
  it('an object resting on the ground does not sink or jitter', () => {
    const ground = sphere('ground', [0, 0, 0], 10, 1000, { static: true });
    // A box-ish sphere resting at y = 10.5 (radius 0.5 on a huge sphere is awkward),
    // so use a flat proxy: a very large sphere centred far below.
    const flat = sphere('flat', [0, -100, 0], 100, 1e6, { static: true });
    const falling = sphere('ball', [0, 6, 0], 0.5, 1);
    simulate([flat, falling], [0, -STANDARD_GRAVITY, 0], 1 / 240, 240 * 6);
    // The ball must come to rest on the surface (y ≈ 0.5) and stay there.
    expect(falling.position[1]).toBeGreaterThan(0.45);
    expect(falling.position[1]).toBeLessThan(0.6);
    expect(length(falling.velocity)).toBeLessThan(0.2);
    void ground;
  });

  it('a dropped ball ends up asleep (no endless micro-jitter)', () => {
    const flat = sphere('flat', [0, -100, 0], 100, 1e6, { static: true });
    const ball = sphere('ball', [0, 3, 0], 0.5, 1);
    simulate([flat, ball], [0, -STANDARD_GRAVITY, 0], 1 / 240, 240 * 8);
    expect(ball.asleep).toBe(true);
  });

  it('the contact solver never injects kinetic energy', () => {
    // Two colliding balls: at no point in the run may the contact solve *increase*
    // the system's kinetic energy. This is the invariant that separates a correct
    // impulse solver from one that slowly explodes.
    const a = sphere('a', [-3, 0, 0], 0.5, 2, { gravityScale: 0, velocity: [6, 0, 0], linearDamping: 0, angularDamping: 0 });
    const b = sphere('b', [3, 0, 0], 0.5, 2, { gravityScale: 0, velocity: [-6, 0, 0], linearDamping: 0, angularDamping: 0 });
    const bodies = [a, b];
    let worstGain = 0;
    for (let i = 0; i < 480; i += 1) {
      const states = bodies.map(toState);
      const manifolds = broadPhase(states).map(([x, y]) => narrowPhase(states[x], states[y])).filter((m) => m !== null);
      const audit = stepAndAudit(bodies, [0, 0, 0], 1 / 480, manifolds as never, { ...DEFAULT_SOLVER, sleepTime: 999 });
      worstGain = Math.max(worstGain, audit.energyGain);
    }
    // A perfectly elastic collision moves up to 100 % of the energy around; what must
    // not happen is the *solver* adding any on top.
    expect(worstGain).toBeLessThan(0.01);
  });

  it('a dropped ball loses energy on every bounce and finally rests', () => {
    const flat = sphere('flat', [0, -100, 0], 100, 1e6, { static: true });
    const ball = sphere('ball', [0, 8, 0], 0.5, 1, { restitution: 0.6, staticFriction: 0.5, dynamicFriction: 0.4 });
    simulate([flat, ball], [0, -STANDARD_GRAVITY, 0], 1 / 480, 480 * 25);
    const restEnergy = totalEnergy([ball]) + ball.mass * STANDARD_GRAVITY * Math.max(0, ball.position[1]);
    const dropEnergy = ball.mass * STANDARD_GRAVITY * 8;
    expect(restEnergy).toBeLessThan(dropEnergy);
    expect(ball.position[1]).toBeCloseTo(0.5, 1);
  });

  it('a fast body is stopped before it tunnels through a static body', () => {
    const wall = sphere('wall', [0, 0, 0], 1, 1e6, { static: true });
    const bullet = sphere('bullet', [-8, 0, 0], 0.2, 1, { gravityScale: 0, velocity: [120, 0, 0], linearDamping: 0 });
    simulate([wall, bullet], [0, 0, 0], 1 / 60, 60, { ...DEFAULT_SOLVER, iterations: 12, sleepTime: 999 });
    // Either it bounces back or it rests on the near side — never the far side.
    expect(bullet.position[0]).toBeLessThan(wall.position[0]);
  });

  it('friction stops a sliding box', () => {
    const ground = sphere('ground', [0, -100, 0], 100, 1e6, { static: true });
    const slider = sphere('box', [0, 0.5, 0], 0.5, 2, {
      velocity: [6, 0, 0], staticFriction: 0.6, dynamicFriction: 0.5, restitution: 0,
      angularDamping: 1,
    });
    simulate([ground, slider], [0, -STANDARD_GRAVITY, 0], 1 / 240, 240 * 6);
    expect(Math.abs(slider.velocity[0])).toBeLessThan(0.5);
  });

  it('a slippery surface lets a sliding object travel further', () => {
    // The object starts *sliding* (no spin), so Coulomb friction is the only thing
    // slowing it. Rolling resistance is disabled so this isolates μ.
    const run = (friction: number): number => {
      const ground = sphere('ground', [0, -100, 0], 100, 1e6, { static: true });
      const slider = sphere('s', [0, 0.5, 0], 0.5, 2, {
        velocity: [6, 0, 0], staticFriction: friction, dynamicFriction: friction, restitution: 0,
        rollingFriction: 0, angularDamping: 1,
      });
      // Freeze rotation so the contact keeps slipping: with a sphere, friction would
      // otherwise convert the slide into a roll within a few centimetres.
      for (let i = 0; i < 240 * 3; i += 1) {
        slider.angularVelocity = [0, 0, 0];
        const states = [toState(ground), toState(slider)];
        const manifolds = broadPhase(states).map(([x, y]) => narrowPhase(states[x], states[y])).filter((m) => m !== null);
        stepPhysics([ground, slider], [0, -STANDARD_GRAVITY, 0], 1 / 240, manifolds as never, { ...DEFAULT_SOLVER, sleepTime: 999 });
      }
      return slider.position[0];
    };
    const slippery = run(0.02);
    const rough = run(0.8);
    expect(slippery).toBeGreaterThan(rough);
    // And a rough surface must actually stop it well inside the run.
    expect(rough).toBeLessThan(6);
  });

  it('a trigger reports contact but applies no impulse', () => {
    const gate = sphere('gate', [0, 0, 0], 1, 1, { static: true, isTrigger: true });
    const ball = sphere('ball', [-3, 0, 0], 0.5, 1, { gravityScale: 0, velocity: [5, 0, 0], linearDamping: 0 });
    simulate([gate, ball], [0, 0, 0], 1 / 60, 60, { ...DEFAULT_SOLVER, sleepTime: 999 });
    expect(ball.position[0]).toBeGreaterThan(0); // passed through
  });

  it('momentum is conserved in a two-body collision', () => {
    const a = sphere('a', [-3, 0, 0], 0.5, 2, { gravityScale: 0, velocity: [5, 0, 0], linearDamping: 0, angularDamping: 0 });
    const b = sphere('b', [3, 0, 0], 0.5, 3, { gravityScale: 0, velocity: [-2, 0, 0], linearDamping: 0, angularDamping: 0 });
    const before = totalLinearMomentum([a, b]);
    simulate([a, b], [0, 0, 0], 1 / 480, 480, { ...DEFAULT_SOLVER, sleepTime: 999 });
    const after = totalLinearMomentum([a, b]);
    expect(length([after[0] - before[0], after[1] - before[1], after[2] - before[2]])).toBeLessThan(0.05);
  });

  it('penetration is never left unresolved beyond the slop', () => {
    const flat = sphere('flat', [0, -100, 0], 100, 1e6, { static: true });
    const bodies = [
      flat,
      sphere('a', [0, 2, 0], 0.5, 1),
      sphere('b', [0.2, 5, 0], 0.5, 1),
      sphere('c', [-0.3, 8, 0], 0.5, 1),
    ];
    for (let i = 0; i < 240 * 10; i += 1) {
      const states = bodies.map(toState);
      const manifolds = broadPhase(states).map(([x, y]) => narrowPhase(states[x], states[y])).filter((m) => m !== null);
      for (const m of manifolds) {
        for (const p of m!.points) expect(p.depth).toBeLessThan(0.35);
      }
      stepPhysics(bodies, [0, -STANDARD_GRAVITY, 0], 1 / 240, manifolds as never);
    }
    for (const body of bodies.slice(1)) {
      expect(Number.isFinite(body.position[1])).toBe(true);
      expect(body.position[1]).toBeGreaterThan(0.3);
    }
  });

  it('sleeping bodies wake when something lands nearby', () => {
    const ball = sphere('ball', [0, 0, 0], 0.5, 1);
    ball.asleep = true;
    ball.sleepTimer = 10;
    expect(wakeNearby([ball], [0, 0.2, 0], 1)).toBe(1);
    expect(ball.asleep).toBe(false);
  });
});

describe('solver stability', () => {
  it('survives a long run without NaN or explosion', () => {
    const flat = sphere('flat', [0, -100, 0], 100, 1e6, { static: true });
    const bodies = [flat];
    for (let i = 0; i < 12; i += 1) {
      bodies.push(sphere(`s${i}`, [(i % 4) * 1.2 - 2, 2 + i * 1.5, Math.floor(i / 4) * 1.2], 0.5, 1));
    }
    simulate(bodies, [0, -STANDARD_GRAVITY, 0], 1 / 240, 240 * 20);
    for (const body of bodies) {
      expect(Number.isFinite(body.position[0])).toBe(true);
      expect(Number.isFinite(body.position[1])).toBe(true);
      expect(Number.isFinite(body.velocity[1])).toBe(true);
      expect(Math.abs(body.position[1])).toBeLessThan(1000);
    }
  });

  it('speed is clamped so a bad input cannot become a NaN in the scene', () => {
    const body = sphere('b', [0, 0, 0], 0.5, 1, { gravityScale: 0, velocity: [100000, 0, 0] });
    stepPhysics([body], [0, 0, 0], 1 / 60, [], DEFAULT_SOLVER);
    expect(length(body.velocity)).toBeLessThanOrEqual(DEFAULT_SOLVER.maxLinearVelocity + 1e-6);
  });

  it('quality profiles differ in iteration count and sleeping aggressiveness', () => {
    expect(SOLVER_PROFILES.low.iterations).toBeLessThan(SOLVER_PROFILES.ultra.iterations);
    expect(SOLVER_PROFILES.low.sleepLinearThreshold).toBeGreaterThan(SOLVER_PROFILES.medium.sleepLinearThreshold);
    expect(SOLVER_PROFILES.low.continuous).toBe(false);
    expect(SOLVER_PROFILES.ultra.continuous).toBe(true);
  });

  it('is deterministic: identical input gives identical output', () => {
    const run = (): V3[] => {
      const flat = sphere('flat', [0, -100, 0], 100, 1e6, { static: true });
      const balls = [
        sphere('a', [0, 3, 0], 0.5, 1),
        sphere('b', [0.4, 6, 0], 0.5, 1),
        sphere('c', [-0.3, 9, 0], 0.5, 2),
      ];
      simulate([flat, ...balls], [0, -STANDARD_GRAVITY, 0], 1 / 240, 600);
      return balls.map((b) => b.position);
    };
    expect(run()).toEqual(run());
  });
});
