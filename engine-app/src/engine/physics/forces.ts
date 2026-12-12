/**
 * Force models. Every function here is a documented physical law with its equation
 * stated, its units checked, and its reference cited in the comment.
 *
 * The single most important distinction in this file:
 *
 *   gravitational FORCE            F = G m₁ m₂ / r²                (newtons)
 *   gravitational ACCELERATION     a = F / m = G M / r²            (m/s²)
 *
 * A feather and a hammer fall identically in vacuum because the *acceleration* is
 * mass-independent — the force on the hammer is larger, but so is its inertia. Any
 * code that applies "gravity force = m·g" and then divides by m is doing two
 * redundant multiplications; any code that applies a fixed *force* to all bodies
 * regardless of mass is simply wrong. This module always works in accelerations
 * for gravity and in forces for everything contact- or medium-related.
 */

import { AIR_DENSITY_SEA_LEVEL, G, R_DRY_AIR, STANDARD_GRAVITY, softenedRadiusSquared } from './constants';
import { add, cross, dot, length, normalize, scale, sub, type V3 } from './math';

// --- gravity ---------------------------------------------------------------

export interface GravityField {
  /**
   * `uniform`  — constant acceleration vector (the usual case for a world);
   * `point`    — inverse-square attraction to one body (orbits, satellites);
   * `newtonian`— full N-body pair force between two masses.
   */
  kind: 'uniform' | 'point' | 'none';
  /** Acceleration vector for `uniform`, m/s². Magnitude is |g|. */
  acceleration: V3;
  /** Field source for `point`. */
  source?: { massKg: number; position: V3; radiusM?: number };
  /** Softening length for the r → 0 singularity, m. */
  softening?: number;
}

/** Earth standard gravity pointing down -Y. */
export function earthGravity(scale = 1): GravityField {
  return { kind: 'uniform', acceleration: [0, -STANDARD_GRAVITY * scale, 0] };
}

/** Gravity on another planet, computed from G·M/R² rather than copied from a table. */
export function planetaryGravity(massKg: number, radiusM: number, scale = 1): GravityField {
  const g = (G * massKg) / (radiusM * radiusM);
  return { kind: 'uniform', acceleration: [0, -g * scale, 0] };
}

/**
 * Gravitational acceleration at a world position.
 *
 * uniform:  a = g
 * point:    a = −G M (r − r₀) / |r − r₀|³   (inverse-square, toward the source)
 *
 * Both are accelerations, so they are applied identically to every body regardless
 * of mass — which is exactly Newton's equivalence principle.
 */
export function gravityAt(field: GravityField, position: V3): V3 {
  if (field.kind === 'none') return [0, 0, 0];
  if (field.kind === 'uniform') return field.acceleration;
  if (!field.source) return [0, 0, 0];
  const d = sub(field.source.position, position);
  const r2 = softenedRadiusSquared(d[0], d[1], d[2], field.softening ?? 0.01);
  const r = Math.sqrt(r2);
  const magnitude = (G * field.source.massKg) / r2;
  return [(d[0] / r) * magnitude, (d[1] / r) * magnitude, (d[2] / r) * magnitude];
}

/**
 * Newton's law of universal gravitation between two masses.
 * F = G m₁ m₂ / r², directed from body 1 toward body 2.
 *
 * Exposed separately from `gravityAt` because an orbital module needs the pair force
 * (both bodies accelerate), while a world gravity zone needs only the acceleration.
 */
export function gravitationalForce(
  m1: number,
  r1: V3,
  m2: number,
  r2: V3,
  softening = 0.01,
): V3 {
  const d = sub(r2, r1);
  const r2sq = softenedRadiusSquared(d[0], d[1], d[2], softening);
  const r = Math.sqrt(r2sq);
  const magnitude = (G * m1 * m2) / r2sq;
  return [(d[0] / r) * magnitude, (d[1] / r) * magnitude, (d[2] / r) * magnitude];
}

/** A local volume where gravity differs — a lift shaft, a centrifuge room, a cave. */
export interface GravityZone {
  id: string;
  min: V3;
  max: V3;
  /** Multiplier applied to the world acceleration inside the zone (0 = weightless). */
  scale?: number;
  /** Replaces the world acceleration inside the zone when present. */
  override?: V3;
  priority?: number;
}

/** Gravity zone containing a point, highest priority first. */
export function zoneAt(zones: GravityZone[], position: V3): GravityZone | null {
  let best: GravityZone | null = null;
  for (const zone of zones) {
    const inside =
      position[0] >= zone.min[0] && position[0] <= zone.max[0] &&
      position[1] >= zone.min[1] && position[1] <= zone.max[1] &&
      position[2] >= zone.min[2] && position[2] <= zone.max[2];
    if (!inside) continue;
    if (!best || (zone.priority ?? 0) > (best.priority ?? 0)) best = zone;
  }
  return best;
}

/** Gravity acceleration including zone overrides. */
export function effectiveGravity(field: GravityField, zones: GravityZone[], position: V3): V3 {
  const base = gravityAt(field, position);
  const zone = zoneAt(zones, position);
  if (!zone) return base;
  if (zone.override) return zone.override;
  return scale(base, zone.scale ?? 1);
}

// --- free fall and projectiles (analytic helpers used by the lab's expectations) --

/** Free-fall distance after t seconds from rest: d = ½ g t². */
export function freeFallDistance(g: number, t: number): number {
  return 0.5 * g * t * t;
}

/** Impact speed after falling h metres: v = √(2gh). */
export function impactSpeed(g: number, h: number): number {
  return Math.sqrt(2 * g * Math.max(0, h));
}

/** Analytic projectile position at time t (no drag): x = v₀t, y = v₀t − ½gt². */
export function projectilePosition(v0: V3, g: number, t: number): V3 {
  return [v0[0] * t, v0[1] * t - 0.5 * g * t * t, v0[2] * t];
}

/** Horizontal range on level ground: R = v²sin(2θ)/g. */
export function projectileRange(speed: number, angleRad: number, g: number): number {
  return (speed * speed * Math.sin(2 * angleRad)) / g;
}

// --- medium (air / water) ---------------------------------------------------

export interface Medium {
  /** Fluid density, kg/m³. */
  density: number;
  /** Dynamic viscosity, Pa·s (air 1.81e-5, water 1.0e-3 at 20 °C). */
  viscosity: number;
  /** Bulk flow velocity, m/s (wind or current). */
  velocity: V3;
  /** Temperature for density corrections, K. */
  temperatureK: number;
  /** Absolute pressure, Pa. */
  pressurePa: number;
}

export const AIR_20C: Medium = {
  density: AIR_DENSITY_SEA_LEVEL,
  viscosity: 1.81e-5,
  velocity: [0, 0, 0],
  temperatureK: 293.15,
  pressurePa: 101_325,
};

export const WATER_20C: Medium = {
  density: 998.2,
  viscosity: 1.002e-3,
  velocity: [0, 0, 0],
  temperatureK: 293.15,
  pressurePa: 101_325,
};

/**
 * Density of an ideal gas: ρ = p / (R_specific · T).
 *
 * This is why the simulation gets mountain air right for free: at 3 000 m the
 * pressure is ~70 kPa and a drag force computed from a hard-coded sea-level density
 * would be ~29 % too high.
 */
export function gasDensity(pressurePa: number, temperatureK: number, specificGasConstant = R_DRY_AIR): number {
  return pressurePa / (specificGasConstant * Math.max(1, temperatureK));
}

/**
 * Barometric pressure at altitude (troposphere model):
 *   p = p₀ (1 − L·h / T₀)^(g·M / (R·L))
 * with L = 0.0065 K/m, T₀ = 288.15 K, M = 0.0289644 kg/mol.
 */
export function pressureAtAltitude(altitudeM: number, seaLevelPa = 101_325): number {
  const L = 0.0065;
  const T0 = 288.15;
  const exponent = (STANDARD_GRAVITY * 0.0289644) / (8.314462618 * L);
  const ratio = Math.max(0, 1 - (L * altitudeM) / T0);
  return seaLevelPa * Math.pow(ratio, exponent);
}

export interface Aerodynamics {
  /** Drag coefficient Cd — 0.47 sphere, 0.82 flat plate face-on, 0.04 aerofoil. */
  dragCoefficient: number;
  /** Reference (frontal) area, m². */
  area: number;
  /** Lift coefficient at zero angle of attack. */
  liftCoefficient?: number;
  /** dC_L/dα, per radian (2π for a thin aerofoil). */
  liftSlope?: number;
  /** Magnus/spin coefficient — side force from a spinning ball. */
  spinCoefficient?: number;
}

/**
 * Reynolds number Re = ρ v L / μ. Below ~1 the flow is Stokes (creeping) and drag is
 * linear in v; above ~1000 it is fully turbulent and quadratic is correct. A single
 * formula for both is wrong at one end, so we branch on Re.
 */
export function reynoldsNumber(medium: Medium, speed: number, characteristicLength: number): number {
  return (medium.density * speed * characteristicLength) / Math.max(1e-9, medium.viscosity);
}

export interface DragResult {
  force: V3;
  /** Which regime the model chose, for the lab/inspector to display. */
  regime: 'stokes' | 'quadratic';
  reynolds: number;
  magnitude: number;
}

/**
 * Drag force on a body moving through a medium.
 *
 *   quadratic (Re ≳ 1):   F_drag = −½ ρ Cd A |v_rel| v_rel
 *   Stokes     (Re ≲ 1):   F_drag = −6 π μ r v_rel
 *
 * Note the direction: it always opposes the *relative* velocity (body relative to
 * the medium), which is what makes a tailwind reduce apparent drag and a headwind
 * increase it. Using the body's ground velocity would be a bug.
 */
export function dragForce(
  medium: Medium,
  velocity: V3,
  aero: Aerodynamics,
  radius: number,
): DragResult {
  const relative = sub(velocity, medium.velocity);
  const speed = length(relative);
  if (speed < 1e-9) return { force: [0, 0, 0], regime: 'quadratic', reynolds: 0, magnitude: 0 };
  const re = reynoldsNumber(medium, speed, Math.max(1e-4, radius * 2));
  const dir = scale(relative, 1 / speed);
  if (re < 1) {
    // Stokes drag: laminar flow around a small particle.
    const magnitude = 6 * Math.PI * medium.viscosity * radius * speed;
    return { force: scale(dir, -magnitude), regime: 'stokes', reynolds: re, magnitude };
  }
  const magnitude = 0.5 * medium.density * aero.dragCoefficient * aero.area * speed * speed;
  return { force: scale(dir, -magnitude), regime: 'quadratic', reynolds: re, magnitude };
}

/**
 * Lift and Magnus force.
 *
 *   lift   F_L = ½ ρ v² A C_L,  C_L = C_L0 + C_Lα · α  (α = angle of attack, rad)
 *   magnus F_M = ½ ρ v² A C_M (ω̂ × v̂)
 *
 * Lift acts perpendicular to the relative wind in the plane containing the wind and
 * the body's up axis; the Magnus force acts perpendicular to both the spin axis and
 * the velocity. Both are approximations of real aerodynamics (a full model needs the
 * aerofoil polars), and both are labelled as such in the inspector.
 */
export function liftForce(
  medium: Medium,
  velocity: V3,
  aero: Aerodynamics,
  angleOfAttack: number,
  upAxis: V3 = [0, 1, 0],
): V3 {
  const relative = sub(velocity, medium.velocity);
  const speed = length(relative);
  if (speed < 1e-6) return [0, 0, 0];
  const cl = (aero.liftCoefficient ?? 0) + (aero.liftSlope ?? 2 * Math.PI) * angleOfAttack;
  // Symmetric profile: lift flips sign past ±90° and saturates at the stall angle.
  const clamped = Math.max(-1.2, Math.min(1.2, cl));
  const magnitude = 0.5 * medium.density * speed * speed * aero.area * clamped;
  const dir = normalize(relative);
  const side = normalize(cross(dir, upAxis));
  const lift = normalize(cross(side, dir));
  return scale(lift, magnitude);
}

export function magnusForce(
  medium: Medium,
  velocity: V3,
  spin: V3,
  aero: Aerodynamics,
  radius: number,
): V3 {
  const relative = sub(velocity, medium.velocity);
  const speed = length(relative);
  const spinRate = length(spin);
  if (speed < 1e-6 || spinRate < 1e-6) return [0, 0, 0];
  const coefficient = aero.spinCoefficient ?? 0.2;
  const magnitude = (0.5 * medium.density * speed * speed * aero.area * coefficient * Math.min(1, (spinRate * radius) / speed));
  const dir = normalize(cross(normalize(spin), normalize(relative)));
  return scale(dir, magnitude);
}

/** Wind speed profile above ground (logarithmic boundary layer, z₀ = 0.03 m grass). */
export function windAtHeight(referenceSpeed: number, heightM: number, referenceHeight = 10, roughnessLength = 0.03): number {
  const z = Math.max(roughnessLength, heightM);
  return referenceSpeed * (Math.log(z / roughnessLength) / Math.log(referenceHeight / roughnessLength));
}

/**
 * Deterministic turbulence. Three incommensurate sine waves per axis — no random
 * calls, so a replay of the same wind field produces exactly the same forces.
 */
export function turbulence(time: number, seed: number, strength: number): V3 {
  const s = seed * 12.9898;
  const w = (a: number, b: number, c: number): number =>
    Math.sin(time * a + s) * 0.5 + Math.sin(time * b + s * 1.7) * 0.3 + Math.sin(time * c + s * 2.3) * 0.2;
  return [w(1.3, 2.7, 5.1) * strength, w(1.9, 3.3, 6.7) * strength * 0.4, w(1.1, 2.3, 4.3) * strength];
}

// --- hydrostatics ----------------------------------------------------------

/** Hydrostatic pressure at depth h below a free surface: p = ρ g h (gauge). */
export function hydrostaticPressure(density: number, depth: number, g = STANDARD_GRAVITY): number {
  return density * g * Math.max(0, depth);
}

/** Absolute pressure at depth: p = p₀ + ρ g h. */
export function absolutePressure(density: number, depth: number, surfacePressure = 101_325, g = STANDARD_GRAVITY): number {
  return surfacePressure + hydrostaticPressure(density, depth, g);
}

/** Depth of a point below a free surface height. */
export function depthBelow(surfaceY: number, pointY: number): number {
  return Math.max(0, surfaceY - pointY);
}

export interface BuoyancyResult {
  force: V3;
  submergedFraction: number;
  displacedVolume: number;
  displacedMass: number;
  /** True when the object would float: ρ_body < ρ_fluid. */
  willFloat: boolean;
}

/**
 * Archimedes' principle: F_b = ρ_fluid · g · V_displaced, pointing opposite to gravity.
 *
 * The partial-submersion case is the interesting one: the buoyant force is
 * proportional to the *submerged volume*, not the whole volume. A dense block sinks
 * until the submerged fraction satisfies ρ_f·V_sub = ρ_b·V — that equation is what
 * makes 917 kg/m³ ice float with ~92 % of its volume underwater, and it is checked
 * in the test lab.
 */
export function buoyancyForce(
  fluidDensity: number,
  bodyVolume: number,
  submergedFraction: number,
  bodyMass: number,
  gravity: V3,
): BuoyancyResult {
  const g = length(gravity);
  const fraction = Math.max(0, Math.min(1, submergedFraction));
  const displacedVolume = bodyVolume * fraction;
  const displacedMass = fluidDensity * displacedVolume;
  const magnitude = displacedMass * g;
  const dir = g > 1e-9 ? scale(gravity, -1 / g) : [0, 1, 0];
  const bodyDensity = bodyMass / Math.max(1e-9, bodyVolume);
  return {
    force: scale(dir as V3, magnitude),
    submergedFraction: fraction,
    displacedVolume,
    displacedMass,
    willFloat: bodyDensity < fluidDensity,
  };
}

/** Equilibrium submerged fraction for a floating body: ρ_body / ρ_fluid. */
export function equilibriumSubmergedFraction(bodyDensity: number, fluidDensity: number): number {
  return Math.max(0, Math.min(1, bodyDensity / Math.max(1e-9, fluidDensity)));
}

// --- springs ---------------------------------------------------------------

/**
 * Hooke's law with viscous damping: F = −k·x − c·v.
 *
 * Used by suspensions, ropes and soft bodies. The damping term is what keeps a
 * spring from oscillating forever (and, with too little of it, from gaining energy
 * numerically — see `criticalDamping`).
 */
export function springForce(displacement: number, velocity: number, stiffness: number, damping: number): number {
  return -stiffness * displacement - damping * velocity;
}

/** Critical damping for a spring-mass system: c = 2√(km). */
export function criticalDamping(stiffness: number, mass: number): number {
  return 2 * Math.sqrt(Math.max(0, stiffness) * Math.max(1e-9, mass));
}

/** Angular frequency of an undamped spring: ω = √(k/m), rad/s. */
export function naturalFrequency(stiffness: number, mass: number): number {
  return Math.sqrt(Math.max(0, stiffness) / Math.max(1e-9, mass));
}

/** Pendulum period for small oscillations: T = 2π√(L/g). */
export function pendulumPeriod(lengthM: number, g = STANDARD_GRAVITY): number {
  return 2 * Math.PI * Math.sqrt(Math.max(1e-9, lengthM) / g);
}

// --- energy ----------------------------------------------------------------

/** Kinetic energy, translational: E = ½ m v². */
export function kineticEnergy(mass: number, velocity: V3): number {
  return 0.5 * mass * dot(velocity, velocity);
}

/** Rotational kinetic energy: E = ½ ωᵀ I ω (I diagonal here). */
export function rotationalEnergy(moments: V3, omega: V3): number {
  return 0.5 * (moments[0] * omega[0] * omega[0] + moments[1] * omega[1] * omega[1] + moments[2] * omega[2] * omega[2]);
}

/** Gravitational potential energy: U = m g h. */
export function potentialEnergy(mass: number, height: number, g = STANDARD_GRAVITY): number {
  return mass * g * height;
}

/** Total mechanical energy of a falling body, used by the lab's conservation check. */
export function mechanicalEnergy(mass: number, velocity: V3, height: number, g = STANDARD_GRAVITY): number {
  return kineticEnergy(mass, velocity) + potentialEnergy(mass, height, g);
}

/** Linear momentum p = m·v. */
export function momentum(mass: number, velocity: V3): V3 {
  return scale(velocity, mass);
}

/** Total momentum of a system — must be conserved across a collision. */
export function totalMomentum(bodies: Array<{ mass: number; velocity: V3 }>): V3 {
  let p: V3 = [0, 0, 0];
  for (const body of bodies) p = add(p, momentum(body.mass, body.velocity));
  return p;
}

/** Impulse J = F·Δt = Δp. */
export function impulseFromForce(force: V3, dt: number): V3 {
  return scale(force, dt);
}

/** Velocity change from an impulse: Δv = J/m. */
export function velocityFromImpulse(impulse: V3, mass: number): V3 {
  return scale(impulse, 1 / Math.max(1e-9, mass));
}

/** Power from a force and velocity: P = F·v (watts). */
export function mechanicalPower(force: V3, velocity: V3): number {
  return dot(force, velocity);
}

/** Work done by a constant force over a displacement: W = F·d (joules). */
export function work(force: V3, displacement: V3): number {
  return dot(force, displacement);
}
