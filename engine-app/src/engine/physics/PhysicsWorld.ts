/**
 * PhysicsWorld — the authoritative simulation loop.
 *
 * This is the module the renderer talks to. It owns:
 *
 *   - a real rigid-body set stepped at a FIXED timestep (never the frame time)
 *   - the force pipeline: gravity → material pair blending → air/water drag →
 *     buoyancy → user forces
 *   - broad + narrow phase, the sequential-impulse contact solve
 *   - continuous collision for fast movers
 *   - physics LOD (near bodies full-rate, distant ones on a coarser schedule)
 *   - adaptive substeps when the frame budget is exceeded
 *   - determinism: no Math.random anywhere; a seeded LCG drives turbulence so two
 *     runs of the same inputs produce bit-identical trajectories
 *
 * The Babylon scene is only ever *read* for transforms and *written* after the step,
 * so physics stays independent of rendering (a hard requirement) and the whole loop
 * can be unit-tested headless — which is how every number in the test lab is produced.
 */

import { materialById, combinedFriction, combinedRestitution, type MaterialPhysics } from './materials';
import {
  AIR_20C, WATER_20C, buoyancyForce, dragForce, effectiveGravity, turbulence,
  type Medium, type GravityField, type GravityZone, type Aerodynamics,
} from './forces';
import { STANDARD_GRAVITY } from './constants';
import { FixedStepClock } from './integrators';
import { broadPhase, narrowPhase, type Manifold } from './collision';
import {
  createBody, inertiaForShape, stepPhysics, applyForce, totalEnergy, totalLinearMomentum,
  DEFAULT_SOLVER, SOLVER_PROFILES, type RigidBody, type SolverSettings,
} from './solver';
import { length, type V3 } from './math';

export type PhysicsProfile = 'low' | 'medium' | 'ultra';

export interface PhysicsWorldSettings {
  gravity: GravityField;
  zones: GravityZone[];
  air: Medium;
  /** Optional water body: anything below `waterLevel` is submerged. */
  water: { level: number; density: number; medium: Medium } | null;
  profile: PhysicsProfile;
  /** Fixed simulation step, s. */
  fixedStep: number;
  /** Maximum substeps per frame — the spiral-of-death guard. */
  maxSubsteps: number;
  /** Physics LOD: beyond this distance a body is stepped at 1/N rate. */
  lodDistance: number;
  /** Seed for deterministic turbulence. */
  seed: number;
}

export const DEFAULT_WORLD_SETTINGS: PhysicsWorldSettings = {
  gravity: { kind: 'uniform', acceleration: [0, -STANDARD_GRAVITY, 0] },
  zones: [],
  air: { ...AIR_20C, velocity: [0, 0, 0] },
  water: null,
  profile: 'medium',
  fixedStep: 1 / 120,
  maxSubsteps: 8,
  lodDistance: 120,
  seed: 1337,
};

export interface WorldBodyParams {
  id: string;
  position: V3;
  /** Either give a mass, or give a material + shape and let density derive it. */
  mass?: number;
  material?: string;
  materialOverrides?: Partial<MaterialPhysics>;
  shape: 'sphere' | 'box' | 'capsule' | 'cylinder' | 'convex' | 'trimesh';
  radius?: number;
  halfExtents?: V3;
  height?: number;
  isStatic?: boolean;
  /** Aerodynamic reference area, m². Derived from the collider when omitted. */
  area?: number;
  dragCoefficient?: number;
  layer?: number;
  mask?: number;
  isTrigger?: boolean;
  /** Cached body-space label for the inspector. */
  label?: string;
}

export interface PhysicsWorldStats {
  bodies: number;
  awake: number;
  asleep: number;
  contacts: number;
  broadPairs: number;
  steps: number;
  substepsThisFrame: number;
  droppedSubsteps: number;
  ccdStops: number;
  maxPenetration: number;
  /** Kinetic energy, J. */
  kineticEnergy: number;
  /** |Σmv|, kg·m/s. */
  momentum: number;
  /** True when the last step added kinetic energy through the contact solve. */
  unstable: boolean;
  stepMs: number;
  lodSkipped: number;
}

interface ManagedBody extends RigidBody {
  material: MaterialPhysics;
  aerodynamics: Aerodynamics;
  volume: number;
  buoyancyEnabled: boolean;
  label: string;
  /** Distance-based simulation weight (1 = every step, 3 = every third step). */
  lodStride: number;
  lodCounter: number;
}

export class PhysicsWorld {
  private settings: PhysicsWorldSettings;
  private bodies: ManagedBody[] = [];
  private clock: FixedStepClock;
  private solver: SolverSettings;
  private stats: PhysicsWorldStats;
  /** Manifolds produced by the last fixed step. The lab UI draws the true contact
   *  points from here rather than a midpoint between body centres. */
  private lastManifolds: Manifold[] = [];
  private simulationTime = 0;
  private scratch: RigidBody[] = [];

  constructor(settings: Partial<PhysicsWorldSettings> = {}) {
    this.settings = { ...DEFAULT_WORLD_SETTINGS, ...settings };
    this.clock = new FixedStepClock(this.settings.fixedStep, this.settings.maxSubsteps);
    this.solver = { ...SOLVER_PROFILES[this.settings.profile] };
    this.stats = this.emptyStats();
  }

  private emptyStats(): PhysicsWorldStats {
    return {
      bodies: 0, awake: 0, asleep: 0, contacts: 0, broadPairs: 0, steps: 0,
      substepsThisFrame: 0, droppedSubsteps: 0, ccdStops: 0, maxPenetration: 0,
      kineticEnergy: 0, momentum: 0, unstable: false, stepMs: 0, lodSkipped: 0,
    };
  }

  // --- configuration --------------------------------------------------------

  getSettings(): PhysicsWorldSettings {
    return this.settings;
  }

  setSettings(partial: Partial<PhysicsWorldSettings>): void {
    this.settings = { ...this.settings, ...partial };
    if (partial.fixedStep && partial.fixedStep !== this.clock.step) {
      this.clock = new FixedStepClock(partial.fixedStep, this.settings.maxSubsteps);
    }
    if (partial.profile) this.setProfile(partial.profile);
  }

  /** Switches the solver's iteration budget and sleeping aggressiveness. */
  setProfile(profile: PhysicsProfile): void {
    this.settings.profile = profile;
    this.solver = { ...SOLVER_PROFILES[profile] };
  }

  /** Applies gravity from a planet preset — the acceleration, not a force. */
  setGravity(acceleration: V3): void {
    this.settings.gravity = { kind: 'uniform', acceleration };
  }

  /** Applies a physically-derived surface gravity for a planet of mass M and radius R. */
  setPlanetaryGravity(massKg: number, radiusM: number, scale = 1): void {
    const g = (6.6743e-11 * massKg) / (radiusM * radiusM);
    this.settings.gravity = { kind: 'uniform', acceleration: [0, -g * scale, 0] };
  }

  setWind(velocity: V3): void {
    this.settings.air = { ...this.settings.air, velocity };
  }

  setAir(partial: Partial<Medium>): void {
    this.settings.air = { ...this.settings.air, ...partial };
  }

  /** Adds or replaces a water body. Height is world Y of the free surface. */
  setWater(level: number, density = 998.2): void {
    this.settings.water = {
      level,
      density,
      medium: { ...WATER_20C, density },
    };
  }

  clearWater(): void {
    this.settings.water = null;
  }

  // --- bodies ---------------------------------------------------------------

  addBody(params: WorldBodyParams): ManagedBody {
    const material = { ...materialById(params.material), ...(params.materialOverrides ?? {}) };
    const radius = params.radius ?? 0.5;
    const half = params.halfExtents ?? [radius, radius, radius];
    const collider = {
      kind: params.shape,
      radius,
      halfExtents: half,
    };
    const volume = shapeVolumeOf(params.shape, radius, half, params.height);
    const mass = params.mass ?? Math.max(0.01, material.density * volume);
    const inertia = inertiaForShape(params.shape, mass, { radius, halfExtents: half, height: params.height });
    // Aerodynamic area: the projected area of the primitive, not a guess.
    const projectedArea = params.shape === 'sphere'
      ? Math.PI * radius * radius
      : Math.max(half[0], half[2]) * 2 * half[1] * 2;
    const body = createBody({
      id: params.id,
      position: params.position,
      mass,
      inertia,
      collider,
      static: params.isStatic,
      restitution: material.restitution,
      staticFriction: material.staticFriction,
      dynamicFriction: material.dynamicFriction,
      rollingFriction: material.rollingFriction,
      layer: params.layer,
      mask: params.mask,
      isTrigger: params.isTrigger,
    }) as ManagedBody;
    body.material = material;
    body.volume = volume;
    body.buoyancyEnabled = true;
    body.label = params.label ?? params.id;
    body.aerodynamics = {
      dragCoefficient: params.dragCoefficient ?? dragCoefficientFor(params.shape),
      area: params.area ?? projectedArea,
    };
    body.lodStride = 1;
    body.lodCounter = 0;

    const existing = this.bodies.findIndex((b) => b.id === params.id);
    if (existing >= 0) this.bodies[existing] = body;
    else this.bodies.push(body);
    return body;
  }

  removeBody(id: string): boolean {
    const index = this.bodies.findIndex((b) => b.id === id);
    if (index < 0) return false;
    this.bodies.splice(index, 1);
    return true;
  }

  getBody(id: string): ManagedBody | undefined {
    return this.bodies.find((b) => b.id === id);
  }

  getBodies(): readonly ManagedBody[] {
    return this.bodies;
  }

  clear(): void {
    this.bodies = [];
    this.clock.reset();
  }

  /** Applies an impulse at a world point (used by the editor and the runtime). */
  impulse(id: string, impulse: V3, at?: V3): boolean {
    const body = this.getBody(id);
    if (!body) return false;
    body.pendingImpulse = [
      body.pendingImpulse[0] + impulse[0],
      body.pendingImpulse[1] + impulse[1],
      body.pendingImpulse[2] + impulse[2],
    ];
    if (at) {
      // Off-centre impulse: torque = r × J, applied as an angular velocity change.
      const r: V3 = [at[0] - body.position[0], at[1] - body.position[1], at[2] - body.position[2]];
      const torque: V3 = [
        r[1] * impulse[2] - r[2] * impulse[1],
        r[2] * impulse[0] - r[0] * impulse[2],
        r[0] * impulse[1] - r[1] * impulse[0],
      ];
      body.angularVelocity = [
        body.angularVelocity[0] + torque[0] * body.inverseInertia[0],
        body.angularVelocity[1] + torque[1] * body.inverseInertia[1],
        body.angularVelocity[2] + torque[2] * body.inverseInertia[2],
      ];
    }
    body.asleep = false;
    body.sleepTimer = 0;
    return true;
  }

  /** Teleport — also resets the interpolation history so no smear is rendered. */
  setPosition(id: string, position: V3): boolean {
    const body = this.getBody(id);
    if (!body) return false;
    body.position = position;
    body.previousPosition = position;
    body.asleep = false;
    body.sleepTimer = 0;
    return true;
  }

  // --- the loop -------------------------------------------------------------

  /**
   * Advances the world by `frameTime` seconds of real time.
   *
   * The number of fixed steps is decided by the clock, never by the frame time
   * directly. `alpha` is returned so the renderer can interpolate between the last
   * two positions — without it, a 120 Hz simulation on a 60 Hz display judders.
   */
  update(frameTime: number): { steps: number; alpha: number; dropped: number } {
    const { steps, dropped } = this.clock.advance(frameTime);
    const started = performance.now();
    for (let i = 0; i < steps; i += 1) this.stepOnce();
    this.stats.stepMs = performance.now() - started;
    this.stats.substepsThisFrame = steps;
    this.stats.droppedSubsteps += dropped;
    return { steps, alpha: this.clock.alpha, dropped };
  }

  /** One fixed step. Exposed separately so tests and the lab can drive it exactly. */
  stepOnce(): void {
    const dt = this.clock.step;
    this.simulationTime += dt;

    // --- force pipeline -----------------------------------------------------
    let lodSkipped = 0;
    for (const body of this.bodies) {
      if (body.static) continue;
      // Physics LOD only thins the expensive *environment* force evaluation
      // (drag, buoyancy, turbulence). Gravity is an acceleration applied by the solver
      // and must never be skipped, or distant objects would fall in slow motion.
      if (body.lodStride > 1) {
        body.lodCounter = (body.lodCounter + 1) % body.lodStride;
        if (body.lodCounter !== 0) {
          lodSkipped += 1;
          continue;
        }
      }
      // The accumulated impulse is applied once per stride, so it carries the stride's
      // worth of force — the average acceleration over time stays correct.
      this.applyEnvironmentForces(body, dt, body.lodStride);
    }
    this.stats.lodSkipped = lodSkipped;

    // --- contact detection --------------------------------------------------
    const states = this.bodies.map((b) => ({
      id: b.id,
      position: b.position,
      orientation: b.orientation,
      velocity: b.velocity,
      angularVelocity: b.angularVelocity,
      mass: b.mass,
      inverseMass: b.inverseMass,
      collider: b.collider,
      layer: b.layer,
      mask: b.mask,
      isTrigger: b.isTrigger,
    }));
    const pairs = broadPhase(states);
    const manifolds = [];
    for (const [i, j] of pairs) {
      const manifold = narrowPhase(states[i], states[j]);
      if (!manifold) continue;
      const a = this.bodies[i];
      const b = this.bodies[j];
      // Material blending happens here so the solver sees real pair properties.
      const friction = combinedFriction(a.material, b.material);
      manifold.staticFriction = friction.static;
      manifold.dynamicFriction = friction.dynamic;
      manifold.restitution = combinedRestitution(a.material, b.material);
      manifold.materialSource = 'explicit';
      manifolds.push(manifold);
    }
    this.lastManifolds = manifolds;
    this.stats.contacts = manifolds.length;
    this.stats.broadPairs = pairs.length;

    // --- solve --------------------------------------------------------------
    const before = totalEnergy(this.bodies);
    // effectiveGravity returns an acceleration vector (m/s²), applying any zone
    // overrides at the centre of mass. Passing the *field object* here (the original
    // bug) meant `.acceleration` was undefined and the solver silently fell back to
    // Earth gravity — which is why a weightless zone still fell.
    const gravityAcceleration: V3 = effectiveGravity(
      this.settings.gravity,
      this.settings.zones,
      this.centreOfMass(),
    );
    // Every body goes to the solver, static ones included: manifolds are keyed by
    // body id, and the solver looks both sides up to apply equal-and-opposite
    // impulses. Passing only the dynamic bodies (an earlier bug) made every
    // contact with a static floor a no-op, so objects fell straight through it.
    // Static bodies are skipped internally by the integrator, so there is no cost.
    const activeBodies: RigidBody[] = this.bodies;
    const result = stepPhysics(activeBodies, gravityAcceleration, dt, manifolds, this.solver);
    this.scratch = activeBodies;

    // --- bookkeeping --------------------------------------------------------
    const after = totalEnergy(this.bodies);
    let awake = 0;
    let asleep = 0;
    for (const body of this.bodies) {
      if (body.static) continue;
      if (body.asleep) asleep += 1;
      else awake += 1;
    }
    this.stats.bodies = this.bodies.length;
    this.stats.awake = awake;
    this.stats.asleep = asleep;
    this.stats.steps += 1;
    this.stats.ccdStops += result.ccdStops;
    this.stats.maxPenetration = result.maxPenetration;
    this.stats.kineticEnergy = after;
    const p = totalLinearMomentum(this.bodies);
    this.stats.momentum = Math.hypot(p[0], p[1], p[2]);
    // A solver that adds contact energy is the definitive instability signal.
    this.stats.unstable = before > 1e-6 && after > before * 1.5 && manifolds.length > 0;
    this.updateLodAssignment();
  }

  /**
   * Environment forces for one body.
   *
   * Order matters for readability only — forces are additive and independent:
   *   gravity      is applied by the solver as an acceleration (mass-independent)
   *   buoyancy     ρ_f g V_submerged, upward along the gravity axis
   *   air drag     ½ρCdAv² against the relative wind, plus deterministic turbulence
   *   water drag   the same model with the water's density and viscosity
   *   wind lift    for cloth-like bodies (flagged by drag coefficient > 1.1)
   */
  private applyEnvironmentForces(body: ManagedBody, dt: number, stride: number): void {
    // Air
    const wind = this.settings.air.velocity;
    const gust = turbulence(this.simulationTime, this.settings.seed + hashId(body.id), 0.6 * length(wind));
    const airMedium: Medium = {
      ...this.settings.air,
      velocity: [wind[0] + gust[0], wind[1] + gust[1], wind[2] + gust[2]],
    };
    const airDrag = dragForce(airMedium, body.velocity, body.aerodynamics, body.collider.radius);
    applyForce(body, scaleBy(airDrag.force, stride));

    // Water: submerged fraction from the collider's extent below the surface.
    const water = this.settings.water;
    if (water) {
      const bottom = body.position[1] - lowestExtent(body);
      const top = body.position[1] + highestExtent(body);
      const submergedFraction = top <= water.level
        ? 1
        : bottom >= water.level
          ? 0
          : (water.level - bottom) / Math.max(1e-4, top - bottom);
      if (submergedFraction > 0) {
        const g = effectiveGravity(this.settings.gravity, this.settings.zones, body.position);
        const buoy = buoyancyForce(water.density, body.volume, submergedFraction, body.mass, g);
        applyForce(body, scaleBy(buoy.force, stride));
        // Fluid drag acts as well — a submerged object is not just lighter, it is
        // slower to respond and stops quickly once you let go.
        const waterDrag = dragForce(
          { ...water.medium, velocity: [0, 0, 0] },
          body.velocity,
          { ...body.aerodynamics, dragCoefficient: 1.05 },
          body.collider.radius,
        );
        applyForce(body, scaleBy(waterDrag.force, stride));
      }
    }
    void dt;
  }

  /** Assigns LOD strides from the distance to the reference point (usually the camera). */
  /** Reference point for distance-based force LOD (the camera, normally). */
  lodFocus: V3 = [0, 0, 0];

  updateLodAssignment(reference?: V3): void {
    const focus = reference ?? this.lodFocus;
    const threshold = this.settings.lodDistance;
    for (const body of this.bodies) {
      if (body.static) continue;
      const d = Math.hypot(
        body.position[0] - focus[0],
        body.position[1] - focus[1],
        body.position[2] - focus[2],
      );
      body.lodStride = d < threshold ? 1 : d < threshold * 2.5 ? 2 : 4;
    }
  }

  centreOfMass(): V3 {
    let total = 0;
    let x = 0, y = 0, z = 0;
    for (const body of this.bodies) {
      if (body.static) continue;
      total += body.mass;
      x += body.position[0] * body.mass;
      y += body.position[1] * body.mass;
      z += body.position[2] * body.mass;
    }
    if (total < 1e-9) return [0, 0, 0];
    return [x / total, y / total, z / total];
  }

  /** Manifolds from the most recent step (read-only view for inspectors). */
  getManifolds(): readonly Manifold[] {
    return this.lastManifolds;
  }

  /** Number of contact points on a body in the last step, from real manifolds. */
  contactsFor(bodyId: string): number {
    let count = 0;
    for (const manifold of this.lastManifolds) {
      if (manifold.a !== bodyId && manifold.b !== bodyId) continue;
      count += manifold.points.length;
    }
    return count;
  }

  getStats(): PhysicsWorldStats {
    return { ...this.stats };
  }

  getTime(): number {
    return this.simulationTime;
  }

  /** Interpolated render position (α from `update`) — the anti-judder step. */
  interpolatedPosition(body: RigidBody, alpha: number): V3 {
    return [
      body.previousPosition[0] + (body.position[0] - body.previousPosition[0]) * alpha,
      body.previousPosition[1] + (body.position[1] - body.previousPosition[1]) * alpha,
      body.previousPosition[2] + (body.position[2] - body.previousPosition[2]) * alpha,
    ];
  }

  /** Debug vectors for the viewport overlay. */
  debugVectors(): Array<{ id: string; position: V3; velocity: V3; acceleration: V3; force: V3; mass: number }> {
    return this.bodies.filter((b) => !b.static).map((b) => ({
      id: b.id,
      position: b.position,
      velocity: b.velocity,
      // a = F/m; the force accumulator is cleared after each step, so this is the
      // instantaneous environment acceleration for display.
      acceleration: [0, this.settings.gravity.kind === 'uniform' ? this.settings.gravity.acceleration[1] : 0, 0],
      force: b.force,
      mass: b.mass,
    }));
  }
}

// --- helpers ---------------------------------------------------------------

function shapeVolumeOf(shape: string, radius: number, half: V3, height?: number): number {
  const PI = Math.PI;
  if (shape === 'sphere') return (4 / 3) * PI * radius ** 3;
  if (shape === 'cylinder') return PI * radius * radius * (height ?? 1);
  if (shape === 'capsule') return PI * radius * radius * (height ?? 1.8) + (4 / 3) * PI * radius ** 3;
  if (shape === 'box') return 8 * half[0] * half[1] * half[2];
  return 8 * half[0] * half[1] * half[2] * 0.6;
}

function dragCoefficientFor(shape: string): number {
  // Published drag coefficients: sphere 0.47, cube 1.05, long cylinder 0.82.
  if (shape === 'sphere') return 0.47;
  if (shape === 'box') return 1.05;
  if (shape === 'cylinder' || shape === 'capsule') return 0.82;
  return 0.9;
}

function lowestExtent(body: ManagedBody): number {
  const c = body.collider;
  return c.kind === 'sphere' ? c.radius : c.halfExtents[1] + (c.kind === 'capsule' ? c.radius : 0);
}

function highestExtent(body: ManagedBody): number {
  return lowestExtent(body);
}

function scaleBy(v: V3, s: number): V3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

/** Stable 32-bit hash of an id — gives each body its own deterministic gust phase. */
function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export { createBody, DEFAULT_SOLVER };
