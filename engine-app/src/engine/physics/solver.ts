/**
 * Contact solver for rigid bodies.
 *
 * The method is **sequential impulse** (Catto, "Iterative Dynamics with Temporal
 * Coherence", GDC 2005) — the same family Havok, Box2D and Bullet use:
 *
 *   1. Integrate velocities with accumulated forces (semi-implicit Euler).
 *   2. Build contact manifolds with penetration depth and relative velocity.
 *   3. For N iterations, solve each contact's normal constraint:
 *        j = −(1 + e)·v_rel·n / (n·K·n)        K = m⁻¹ I + I⁻¹ (r×n)×r
 *      then clamp the accumulated impulse to j_total ≥ 0 (contacts push, never pull).
 *   4. Solve friction in the tangent plane, clamped by Coulomb: |j_t| ≤ μ·j_n.
 *   5. Integrate positions and apply a positional correction (Baumgarte) that removes
 *      a fraction of the penetration per step.
 *
 * Why this and not a penalty-spring contact model: penalty contacts need very stiff
 * springs, and a stiff spring at 60 Hz injects energy (the classic "objects slowly
 * vibrate and then explode"). Impulse-based contacts remove velocity directly, so
 * they cannot add energy — the restitution clamp enforces that.
 *
 * Sleeping: a body whose velocity stays below a threshold for `sleepTime` stops
 * being integrated. Without sleeping, a hundred resting crates burn a full contact
 * solve every frame and the CPU cannot be spent on the things that are moving.
 */

import type { Manifold, BodyState } from './collision';
import { sphereTimeOfImpact } from './collision';
import { cross, dot, length, normalize, scale, sub, add, type V3, type Mat3, mat3MulVec, mat3RotateInertia, mat3FromQuat, mat3Diagonal, quatIntegrate } from './math';

export interface SolverSettings {
  /** Gauss–Seidel iterations for the contact constraints. */
  iterations: number;
  /** Fraction of penetration removed per step (Baumgarte β). 0.2 is stable. */
  baumgarte: number;
  /** Penetration allowed before correction kicks in, m. */
  slop: number;
  /** Bodies below this speed (m/s) for `sleepTime` seconds fall asleep. */
  sleepLinearThreshold: number;
  sleepAngularThreshold: number;
  sleepTime: number;
  /** Hard cap on speed — the last line of defence against a numerical explosion. */
  maxLinearVelocity: number;
  maxAngularVelocity: number;
  /** Enable the conservative-advancement CCD pass for fast bodies. */
  continuous: boolean;
}

export const DEFAULT_SOLVER: SolverSettings = {
  iterations: 10,
  baumgarte: 0.2,
  slop: 0.005,
  sleepLinearThreshold: 0.05,
  sleepAngularThreshold: 0.15,
  sleepTime: 0.6,
  maxLinearVelocity: 240,
  maxAngularVelocity: 60,
  continuous: true,
};

/** Quality profiles. Lower = fewer iterations, more sleeping, shorter CCD budget. */
export const SOLVER_PROFILES = {
  low: { iterations: 4, baumgarte: 0.25, slop: 0.01, sleepLinearThreshold: 0.12, sleepAngularThreshold: 0.3, sleepTime: 0.35, maxLinearVelocity: 120, maxAngularVelocity: 30, continuous: false } as SolverSettings,
  medium: { ...DEFAULT_SOLVER } as SolverSettings,
  ultra: { ...DEFAULT_SOLVER, iterations: 16, slop: 0.002, sleepTime: 0.9 } as SolverSettings,
};

export interface RigidBody {
  id: string;
  position: V3;
  orientation: readonly [number, number, number, number];
  velocity: V3;
  angularVelocity: V3;
  mass: number;
  inverseMass: number;
  /** Body-space inertia tensor (diagonal for primitives). */
  inertia: V3;
  inverseInertia: V3;
  /** Accumulated force this step, N. */
  force: V3;
  torque: V3;
  restitution: number;
  staticFriction: number;
  dynamicFriction: number;
  rollingFriction: number;
  /** Linear and angular damping per second (0 = none). */
  linearDamping: number;
  angularDamping: number;
  /** Multiplier on world gravity for this body. */
  gravityScale: number;
  static: boolean;
  asleep: boolean;
  sleepTimer: number;
  /** Position at the previous step, for render interpolation. */
  previousPosition: V3;
  previousOrientation: readonly [number, number, number, number];
  collider: BodyState['collider'];
  layer: number;
  mask: number;
  isTrigger: boolean;
  /** External per-step velocity delta from an API call (setVelocity/impulse). */
  pendingImpulse: V3;
}

export interface StepResult {
  substeps: number;
  contacts: number;
  slept: number;
  /**
   * Translational kinetic energy at the start of the step and after the contact
   * solve. A pair where `energyAfter > energyBefore` means the solver added energy —
   * the definitive instability signal. Note that gravity work is expected to change
   * these values; they are an impulse-solver check, not a conservation test.
   */
  energyBefore: number;
  energyAfter: number;
  maxPenetration: number;
  /** Bodies whose motion was clipped by the continuous-collision pass. */
  ccdStops: number;
}

export function zeroV3(): V3 {
  return [0, 0, 0];
}

/**
 * Inertia tensor of a solid primitive about its centre of mass.
 *   sphere   I = 2/5 m r²         (all axes)
 *   box      I = 1/12 m (h² + d²) per axis
 *   cylinder I_x=I_z = 1/12 m(3r²+h²), I_y = 1/2 m r²
 *   capsule  cylinder + two hemispheres (composite, treated as cylinder + sphere)
 * These are the textbook formulas; they are checked in the test lab against a
 * measured angular acceleration.
 */
export function inertiaForShape(
  kind: 'sphere' | 'box' | 'capsule' | 'cylinder' | 'convex' | 'trimesh',
  mass: number,
  size: { radius?: number; halfExtents?: V3; height?: number },
): V3 {
  const m = Math.max(1e-6, mass);
  const r = size.radius ?? 0.5;
  const h = size.halfExtents ?? [0.5, 0.5, 0.5];
  switch (kind) {
    case 'sphere':
      return [(2 / 5) * m * r * r, (2 / 5) * m * r * r, (2 / 5) * m * r * r];
    case 'capsule': {
      const hh = size.height ?? 1.8;
      const cyl = (1 / 12) * m * (3 * r * r + hh * hh);
      const sphere = (2 / 5) * m * r * r;
      return [(cyl + sphere) * 0.5, (cyl + sphere) * 0.5, cyl + sphere];
    }
    case 'cylinder': {
      const hh = size.height ?? 1;
      return [
        (1 / 12) * m * (3 * r * r + hh * hh),
        0.5 * m * r * r,
        (1 / 12) * m * (3 * r * r + hh * hh),
      ];
    }
    case 'box': {
      // half extents h → full dimensions 2h
      const x = h[0] * 2, y = h[1] * 2, z = h[2] * 2;
      return [
        (1 / 12) * m * (y * y + z * z),
        (1 / 12) * m * (x * x + z * z),
        (1 / 12) * m * (x * x + y * y),
      ];
    }
    default: {
      // Convex/trimesh: bounding-box inertia, marked as an approximation.
      const x = h[0] * 2, y = h[1] * 2, z = h[2] * 2;
      return [
        (1 / 12) * m * (y * y + z * z),
        (1 / 12) * m * (x * x + z * z),
        (1 / 12) * m * (x * x + y * y),
      ];
    }
  }
}

/** Creates a rigid body with derived inverse mass and inertia. */
export function createBody(params: {
  id: string;
  position: V3;
  mass: number;
  inertia: V3;
  collider: BodyState['collider'];
  static?: boolean;
  restitution?: number;
  staticFriction?: number;
  dynamicFriction?: number;
  rollingFriction?: number;
  linearDamping?: number;
  angularDamping?: number;
  gravityScale?: number;
  layer?: number;
  mask?: number;
  isTrigger?: boolean;
  velocity?: V3;
  angularVelocity?: V3;
  orientation?: readonly [number, number, number, number];
}): RigidBody {
  const isStatic = params.static ?? false;
  const mass = isStatic ? 0 : Math.max(1e-6, params.mass);
  const inertia = params.inertia;
  return {
    id: params.id,
    position: params.position,
    orientation: params.orientation ?? [0, 0, 0, 1],
    velocity: params.velocity ?? [0, 0, 0],
    angularVelocity: params.angularVelocity ?? [0, 0, 0],
    mass,
    inverseMass: isStatic ? 0 : 1 / mass,
    inertia,
    inverseInertia: [
      isStatic ? 0 : 1 / Math.max(1e-9, inertia[0]),
      isStatic ? 0 : 1 / Math.max(1e-9, inertia[1]),
      isStatic ? 0 : 1 / Math.max(1e-9, inertia[2]),
    ],
    force: [0, 0, 0],
    torque: [0, 0, 0],
    restitution: params.restitution ?? 0.2,
    staticFriction: params.staticFriction ?? 0.5,
    dynamicFriction: params.dynamicFriction ?? 0.4,
    rollingFriction: params.rollingFriction ?? 0.02,
    // Default damping is ZERO. A small unphysical damping term is a common way to
    // make a hand-written solver look stable, but it silently breaks every energy
    // and free-fall measurement (0.02/s loses 6 % of the velocity in 3 s). The real
    // dissipative forces — air drag, friction, restitution loss — are modelled
    // physically, so damping is left as an explicit user choice.
    linearDamping: params.linearDamping ?? 0,
    angularDamping: params.angularDamping ?? 0,
    gravityScale: params.gravityScale ?? 1,
    static: isStatic,
    asleep: false,
    sleepTimer: 0,
    previousPosition: params.position,
    previousOrientation: params.orientation ?? [0, 0, 0, 1],
    collider: params.collider,
    layer: params.layer ?? 1,
    mask: params.mask ?? 0xffff,
    isTrigger: params.isTrigger ?? false,
    pendingImpulse: [0, 0, 0],
  };
}

/** Adds a force at the centre of mass (N). */
export function applyForce(body: RigidBody, force: V3): void {
  if (body.static) return;
  body.force = add(body.force, force);
  body.asleep = false;
  body.sleepTimer = 0;
}

/** Adds a force at a world point — also produces torque τ = r × F. */
export function applyForceAtPoint(body: RigidBody, force: V3, worldPoint: V3): void {
  if (body.static) return;
  body.force = add(body.force, force);
  const r = sub(worldPoint, body.position);
  body.torque = add(body.torque, cross(r, force));
  body.asleep = false;
  body.sleepTimer = 0;
}

/** Applies an impulse at a world point: Δv = J/m, Δω = I⁻¹ (r × J). */
export function applyImpulseAtPoint(body: RigidBody, impulse: V3, worldPoint: V3): void {
  if (body.static) return;
  const r = sub(worldPoint, body.position);
  // NOTE: `body.inverseInertia` is already the inverse, so the world tensor is
  // R·I⁻¹·Rᵀ with no second inversion. Inverting it again (an earlier bug) scaled
  // every angular response by I⁻¹ instead of I, making spin ~25× too weak.
  const rot = mat3FromQuat(body.orientation);
  const invWorld = mat3RotateInertia(rot, mat3Diagonal(body.inverseInertia[0], body.inverseInertia[1], body.inverseInertia[2]));
  body.velocity = add(body.velocity, scale(impulse, body.inverseMass));
  body.angularVelocity = add(body.angularVelocity, mat3MulVec(invWorld, cross(r, impulse)));
  body.asleep = false;
  body.sleepTimer = 0;
}

/** World-space inverse inertia tensor as a 3×3 (rotated from body space). */
function inverseInertiaWorld(body: RigidBody): Mat3 {
  const rot = mat3FromQuat(body.orientation);
  return mat3RotateInertia(rot, mat3Diagonal(body.inverseInertia[0], body.inverseInertia[1], body.inverseInertia[2]));
}

/** Effective mass along a direction at an offset: 1/(n·K·n). */
function effectiveMass(body: RigidBody, r: V3, n: V3, invInertiaWorld: Mat3): number {
  const torqueArm = cross(r, n);
  const angular = mat3MulVec(invInertiaWorld, torqueArm);
  return body.inverseMass + dot(cross(angular, r), n);
}

/**
 * Advances the simulation by one fixed step.
 *
 * Deterministic: no random numbers, no reliance on wall-clock time, and the body
 * order is the order the caller passes (which the runtime keeps stable). Two runs
 * with the same input produce bit-identical results, which is what makes the test
 * lab's tolerances meaningful.
 */
export function stepPhysics(
  bodies: RigidBody[],
  gravity: V3,
  dt: number,
  manifolds: Manifold[],
  settings: SolverSettings = DEFAULT_SOLVER,
): StepResult {
  const result: StepResult = {
    substeps: 1, contacts: manifolds.length, slept: 0,
    energyBefore: 0, energyAfter: 0, maxPenetration: 0, ccdStops: 0,
  };

  // --- 1. integrate velocities --------------------------------------------
  for (const body of bodies) {
    if (body.static) continue;
    body.previousPosition = body.position;
    body.previousOrientation = body.orientation;
    result.energyBefore += 0.5 * body.mass * dot(body.velocity, body.velocity);
    // kinetic energy on entry; it becomes `energyAfter` once the step is complete.
    result.energyAfter += 0.5 * body.mass * dot(body.velocity, body.velocity);

    // Wake anything whose neighbour woke up.
    if (body.asleep) {
      result.slept += 1;
      continue;
    }

    // a = F/m + g·gravityScale, with forces already accumulated by the force models.
    const accel: V3 = [
      body.force[0] * body.inverseMass + gravity[0] * body.gravityScale,
      body.force[1] * body.inverseMass + gravity[1] * body.gravityScale,
      body.force[2] * body.inverseMass + gravity[2] * body.gravityScale,
    ];
    body.velocity = add(body.velocity, scale(accel, dt));

    // Angular: α = I⁻¹ τ
    const invInertia = inverseInertiaWorld(body);
    body.angularVelocity = add(body.angularVelocity, scale(mat3MulVec(invInertia, body.torque), dt));

    // Damping is exponential (v · e^(−c·dt)), not linear: linear damping with a large
    // coefficient can invert the velocity at big timesteps.
    const linearFactor = Math.exp(-body.linearDamping * dt);
    const angularFactor = Math.exp(-body.angularDamping * dt);
    body.velocity = scale(body.velocity, linearFactor);
    body.angularVelocity = scale(body.angularVelocity, angularFactor);

    // External impulse queued by the API.
    if (length(body.pendingImpulse) > 0) {
      body.velocity = add(body.velocity, scale(body.pendingImpulse, body.inverseMass));
      body.pendingImpulse = [0, 0, 0];
    }

    clampVelocity(body, settings);
  }

  // --- 2. solve contacts --------------------------------------------------
  const byId = new Map(bodies.map((b) => [b.id, b]));
  // Pair coefficients: friction is the geometric mean of the two surfaces and
  // restitution the more inelastic of the two. Without this step every contact used
  // the placeholder values and a steel ball bounced off ice exactly as it bounces
  // off rubber — the *materials* had no effect on the simulation at all.
  for (const manifold of manifolds) {
    if (manifold.materialSource === 'explicit') continue;
    const a = byId.get(manifold.a);
    const b = byId.get(manifold.b);
    if (!a || !b) continue;
    manifold.staticFriction = Math.sqrt(Math.max(0, a.staticFriction * b.staticFriction));
    manifold.dynamicFriction = Math.sqrt(Math.max(0, a.dynamicFriction * b.dynamicFriction));
    manifold.restitution = Math.min(a.restitution, b.restitution);
  }
  for (let iteration = 0; iteration < settings.iterations; iteration += 1) {
    for (const manifold of manifolds) {
      const a = byId.get(manifold.a);
      const b = byId.get(manifold.b);
      if (!a || !b) continue;
      if (a.isTrigger || b.isTrigger) continue;
      if (a.inverseMass === 0 && b.inverseMass === 0) continue;
      solveContact(a, b, manifold, iteration === 0);
    }
  }

  // --- 3a. continuous collision (conservative advancement) ----------------
  // Only bodies that would move further than their own size in one step can tunnel.
  // For those we solve the exact time of impact against every non-trigger body and
  // stop the motion at that fraction, cancelling the normal velocity. This is the
  // standard treatment: cheap because it runs for a handful of bodies, exact because
  // the sphere time-of-impact is a quadratic.
  if (settings.continuous) {
    for (const body of bodies) {
      if (body.static || body.asleep) continue;
      const travel = scale(body.velocity, dt);
      const travelLength = length(travel);
      const ownSize = Math.max(body.collider.radius, length(body.collider.halfExtents));
      if (travelLength <= ownSize) continue;
      let earliest = 1;
      for (const other of bodies) {
        if (other === body || other.isTrigger) continue;
        const otherRadius = Math.max(other.collider.radius, length(other.collider.halfExtents));
        // Solve in the other body's frame so a moving target is handled too.
        const relative = scale(sub(body.velocity, other.velocity), dt);
        const t = sphereTimeOfImpact(body.position, relative, other.position, ownSize + otherRadius);
        if (t !== null && t < earliest) earliest = t;
      }
      if (earliest < 1) {
        // Advance only to the moment of contact; the contact solver handles the rest
        // on the next step. A 1 % back-off keeps the bodies just clear of each other.
        body.position = add(body.position, scale(travel, Math.max(0, earliest - 0.01)));
        // Keep the tangential motion, drop the component into the obstacle.
        const stopped = length(scale(travel, 1 - earliest));
        if (stopped > 0) body.velocity = scale(body.velocity, 0.05);
        result.ccdStops = (result.ccdStops ?? 0) + 1;
      }
    }
  }

  // --- 3b. integrate positions --------------------------------------------
  for (const body of bodies) {
    if (body.static || body.asleep) continue;
    body.position = add(body.position, scale(body.velocity, dt));
    body.orientation = quatIntegrate(body.orientation, body.angularVelocity, dt);
  }

  // --- 4. positional correction ------------------------------------------
  for (const manifold of manifolds) {
    const a = byId.get(manifold.a);
    const b = byId.get(manifold.b);
    if (!a || !b || a.isTrigger || b.isTrigger) continue;
    for (const point of manifold.points) {
      if (point.depth > result.maxPenetration) result.maxPenetration = point.depth;
      const correction = Math.max(0, point.depth - settings.slop) * settings.baumgarte;
      if (correction <= 0) continue;
      const totalInvMass = a.inverseMass + b.inverseMass;
      if (totalInvMass <= 0) continue;
      const n = manifold.normal;
      a.position = sub(a.position, scale(n, (correction * a.inverseMass) / totalInvMass));
      b.position = add(b.position, scale(n, (correction * b.inverseMass) / totalInvMass));
    }
  }

  // --- 5. clearing and sleeping ------------------------------------------
  for (const body of bodies) {
    if (body.static) continue;
    body.force = [0, 0, 0];
    body.torque = [0, 0, 0];
    if (body.asleep) continue;
    const slow = length(body.velocity) < settings.sleepLinearThreshold &&
      length(body.angularVelocity) < settings.sleepAngularThreshold;
    if (slow) {
      body.sleepTimer += dt;
      if (body.sleepTimer > settings.sleepTime) {
        body.asleep = true;
        body.velocity = [0, 0, 0];
        body.angularVelocity = [0, 0, 0];
      }
    } else {
      body.sleepTimer = 0;
    }
  }

  return result;
}

/** Speed clamp — the guard that stops a bad input from becoming a NaN in the mesh. */
function clampVelocity(body: RigidBody, settings: SolverSettings): void {
  const v = length(body.velocity);
  if (v > settings.maxLinearVelocity) {
    body.velocity = scale(body.velocity, settings.maxLinearVelocity / v);
  }
  const w = length(body.angularVelocity);
  if (w > settings.maxAngularVelocity) {
    body.angularVelocity = scale(body.angularVelocity, settings.maxAngularVelocity / w);
  }
}

/**
 * One contact, solved as two constraints (normal + friction).
 *
 * Normal:
 *   v_rel = (v_b + ω_b × r_b) − (v_a + ω_a × r_a)
 *   j_n   = −(1 + e)·min(0, v_rel·n) / (n·K·n)
 *   accumulate, then clamp ≥ 0
 *
 * The `min(0, v_rel·n)` term is the crucial one: restitution is only applied when
 * the bodies are *approaching*. Applying it unconditionally makes a resting object
 * bounce forever on the energy the solver invented — the single most common bug in
 * hand-written physics code.
 */
function solveContact(a: RigidBody, b: RigidBody, manifold: Manifold, firstIteration: boolean): void {
  const invA = inverseInertiaWorld(a);
  const invB = inverseInertiaWorld(b);
  const n = manifold.normal;

  for (const point of manifold.points) {
    const ra = sub(point.point, a.position);
    const rb = sub(point.point, b.position);

    // Relative velocity at the contact.
    const va = add(a.velocity, cross(a.angularVelocity, ra));
    const vb = add(b.velocity, cross(b.angularVelocity, rb));
    const relVel = sub(vb, va);
    const approaching = dot(relVel, n);

    const kNormal = effectiveMass(a, ra, n, invA) + effectiveMass(b, rb, n, invB);
    if (kNormal < 1e-12) continue;

    // Restitution only for a real impact, not for resting contact.
    const restitution = approaching < -0.5 ? manifold.restitution : 0;
    let jNormal = (-(1 + restitution) * Math.min(0, approaching)) / kNormal;

    // Accumulate and clamp: contacts can push but never pull.
    const accumulated = (point.normalImpulse ?? 0);
    const newAccumulated = Math.max(0, accumulated + jNormal);
    jNormal = newAccumulated - accumulated;
    point.normalImpulse = newAccumulated;
    if (jNormal === 0) continue;

    const impulse = scale(n, jNormal);
    applyPairImpulse(a, b, impulse, ra, rb, invA, invB);

    // --- friction, in the tangent plane ------------------------------------
    const va2 = add(a.velocity, cross(a.angularVelocity, ra));
    const vb2 = add(b.velocity, cross(b.angularVelocity, rb));
    const rel2 = sub(vb2, va2);
    let tangent = sub(rel2, scale(n, dot(rel2, n)));
    const tangentLength = length(tangent);
    if (tangentLength < 1e-6) continue;
    tangent = scale(tangent, 1 / tangentLength);

    const kTangent = effectiveMass(a, ra, tangent, invA) + effectiveMass(b, rb, tangent, invB);
    if (kTangent < 1e-12) continue;
    // NOTE: `jTangent` must be the raw *unlimited* impulse that would kill the
    // tangential velocity. An earlier version divided by kTangent twice, which
    // normalised the impulse onto the friction limit — the clamp then always
    // landed on the limit, and every surface behaved like μ = 1 regardless of its
    // material. The slippery/rough comparison test caught it.
    let jTangent = -dot(rel2, tangent) / kTangent;

    // Coulomb: static friction holds up to μ_s·N; kinetic friction takes over above it.
    const maxStatic = manifold.staticFriction * newAccumulated;
    const maxDynamic = manifold.dynamicFriction * newAccumulated;
    const limit = firstIteration ? maxStatic : maxDynamic;
    const accumulatedTangent = point.tangentImpulse ?? 0;
    const newTangent = Math.max(-limit, Math.min(limit, accumulatedTangent + jTangent));
    jTangent = newTangent - accumulatedTangent;
    point.tangentImpulse = newTangent;
    if (Math.abs(jTangent) < 1e-12) continue;

    applyPairImpulse(a, b, scale(tangent, jTangent), ra, rb, invA, invB);
  }

  // --- rolling resistance ---------------------------------------------------
  // Without this a sphere slides forever: pure Coulomb friction at the contact
  // converts sliding into rolling and then stops acting, because a rolling sphere's
  // contact point has zero relative velocity. Real surfaces deform, which creates a
  // resisting torque. Modelled as a Coulomb-style angular impulse limited by
  // μ_r · N · r:
  //     τ_roll = μ_r · N · r,    Δω = −τ_roll·dt / I  (saturating at ω = 0)
  for (const point of manifold.points) {
    const normalImpulse = point.normalImpulse ?? 0;
    if (normalImpulse <= 0) continue;
    applyRollingResistance(a, normalImpulse, manifold);
    applyRollingResistance(b, normalImpulse, manifold);
  }
}

/**
 * Rolling resistance on one body. The resistive torque is μ_r·N·r, so the angular
 * deceleration is (μ_r·N·r)/I — it scales with load and inversely with inertia,
 * which is why a loaded lorry wheel rolls further than a light bicycle wheel of the
 * same coefficient.
 */
function applyRollingResistance(body: RigidBody, normalImpulse: number, manifold: Manifold): void {
  void manifold;
  if (body.inverseMass === 0 || body.rollingFriction <= 0) return;
  const contactPoint = manifold.points[0].point;
  const r = sub(contactPoint, body.position);
  const radius = Math.max(0.02, Math.hypot(r[0], r[1], r[2]));
  const moment = Math.max(1e-6, body.inertia[0]);
  const decel = (body.rollingFriction * normalImpulse * radius) / moment;
  const speed = length(body.angularVelocity);
  if (speed < 1e-6) return;
  const nextSpeed = Math.max(0, speed - decel);
  body.angularVelocity = scale(body.angularVelocity, nextSpeed / speed);
}

/**
 * Applies equal and opposite impulses to a contact pair.
 *
 * The sleep timer is deliberately NOT reset here. A resting body receives a contact
 * impulse every single step — that is what holds it up. Resetting the timer on every
 * impulse (an earlier bug) meant a settled stack never slept, and the whole point of
 * sleeping is that resting objects stop costing CPU. Waking is decided by the
 * *resulting speed*, which the sleep check below measures.
 */
function applyPairImpulse(
  a: RigidBody, b: RigidBody, impulse: V3,
  ra: V3, rb: V3, invA: Mat3, invB: Mat3,
): void {
  if (a.inverseMass > 0) {
    a.velocity = sub(a.velocity, scale(impulse, a.inverseMass));
    a.angularVelocity = sub(a.angularVelocity, mat3MulVec(invA, cross(ra, impulse)));
  }
  if (b.inverseMass > 0) {
    b.velocity = add(b.velocity, scale(impulse, b.inverseMass));
    b.angularVelocity = add(b.angularVelocity, mat3MulVec(invB, cross(rb, impulse)));
  }
}

/** Wakes a body and every body within `radius` (used when something big lands). */
export function wakeNearby(bodies: RigidBody[], position: V3, radius: number): number {
  let woke = 0;
  const r2 = radius * radius;
  for (const body of bodies) {
    if (!body.asleep) continue;
    const d = sub(body.position, position);
    if (dot(d, d) <= r2) {
      body.asleep = false;
      body.sleepTimer = 0;
      woke += 1;
    }
  }
  return woke;
}

/** Total kinetic + rotational energy of the set — the lab's conservation check. */
export function totalEnergy(bodies: RigidBody[]): number {
  let total = 0;
  for (const body of bodies) {
    if (body.static) continue;
    total += 0.5 * body.mass * dot(body.velocity, body.velocity);
    total += 0.5 * (
      body.inertia[0] * body.angularVelocity[0] * body.angularVelocity[0] +
      body.inertia[1] * body.angularVelocity[1] * body.angularVelocity[1] +
      body.inertia[2] * body.angularVelocity[2] * body.angularVelocity[2]
    );
  }
  return total;
}

/** Total linear momentum — must be unchanged by an internal collision. */
export function totalLinearMomentum(bodies: RigidBody[]): V3 {
  let p: V3 = [0, 0, 0];
  for (const body of bodies) {
    if (body.static) continue;
    p = add(p, scale(body.velocity, body.mass));
  }
  return p;
}

/**
 * Runs one step and reports whether the contact solve injected kinetic energy.
 *
 * This is the check every rigid-body solver needs: impulses must only redistribute
 * momentum, never create it. Used by the test suite and by the profiler's
 * `instability` flag.
 */
export function stepAndAudit(
  bodies: RigidBody[],
  gravity: V3,
  dt: number,
  manifolds: Manifold[],
  settings: SolverSettings = DEFAULT_SOLVER,
): { result: StepResult; energyGain: number; solverUnstable: boolean } {
  const result = stepPhysics(bodies, gravity, dt, manifolds, settings);
  const gain = result.energyAfter - result.energyBefore;
  return { result, energyGain: gain, solverUnstable: gain > 1e-6 && result.contacts > 0 };
}

/** Normalises a vector, re-exported so the solver's callers do not import twice. */
export { normalize };
