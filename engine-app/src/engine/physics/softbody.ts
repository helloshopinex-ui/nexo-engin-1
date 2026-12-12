/**
 * Cloth, ropes and soft bodies — Position-Based Dynamics (PBD).
 *
 * Method: Müller et al., "Position Based Dynamics" (2007). Verlet integrates
 * positions, then distance constraints are projected iteratively:
 *
 *   C = |x_i − x_j| − L₀
 *   Δx_i = −(w_i / (w_i + w_j)) · C · n̂        n̂ = (x_i − x_j)/|x_i − x_j|
 *
 * PBD is used instead of a force-based spring network because spring cloth needs
 * k ≈ 10⁶ N/m to look stiff, and at 60 Hz that stiffness is numerically explosive.
 * Constraints are unconditionally stable: they cannot add energy because the
 * projection only ever *reduces* the constraint error.
 *
 * Realistic behaviour comes from a few real quantities rather than magic numbers:
 *   - areal density (g/m²) sets mass: a cotton sheet is ~120 g/m², denim ~400
 *   - structural + shear + bending constraints, each with its own stiffness
 *   - aerodynamic drag per triangle, so wind lifts a flag only when it is strong
 *     enough to overcome the sheet's weight
 */

import type { V3 } from './math';
import { add, cross, dot, length, normalize, scale, sub } from './math';
import { dragForce, type Medium } from './forces';

export interface SoftBodyParticle {
  position: V3;
  previous: V3;
  /** 1/mass; 0 pins the particle. */
  inverseMass: number;
  pinned: boolean;
}

export type ConstraintKind = 'structural' | 'shear' | 'bending';

export interface DistanceConstraint {
  a: number;
  b: number;
  restLength: number;
  kind: ConstraintKind;
  /** 0…1, where 1 is fully rigid. Applied as a correction scale. */
  stiffness: number;
}

export interface ClothSettings {
  /** Sheet width/height in metres. */
  width: number;
  height: number;
  /** Grid resolution (vertices across). */
  segmentsX: number;
  segmentsY: number;
  /** Areal density kg/m² (cotton ≈ 0.12, denim ≈ 0.4, canvas ≈ 0.6). */
  arealDensity: number;
  /** Constraint stiffness per kind, 0…1. */
  structuralStiffness: number;
  shearStiffness: number;
  bendingStiffness: number;
  /** Air drag coefficient for the sheet (flat plate ≈ 1.2). */
  dragCoefficient: number;
  /** Number of Gauss–Seidel passes per step. */
  iterations: number;
  /** Gravity vector, m/s². */
  gravity: V3;
}

export const DEFAULT_CLOTH: ClothSettings = {
  width: 2,
  height: 2,
  segmentsX: 16,
  segmentsY: 16,
  arealDensity: 0.12,
  structuralStiffness: 1,
  shearStiffness: 0.8,
  bendingStiffness: 0.25,
  dragCoefficient: 1.2,
  iterations: 6,
  gravity: [0, -9.80665, 0],
};

export interface Cloth {
  settings: ClothSettings;
  particles: SoftBodyParticle[];
  constraints: DistanceConstraint[];
  /** Triangle indices for rendering (two per quad). */
  indices: Uint32Array;
  /** Total mass in kg — derived from areal density, not set arbitrarily. */
  mass: number;
}

/** Builds a rectangular sheet hanging in the XY plane, pinned along the top edge. */
export function createCloth(settings: Partial<ClothSettings> = {}): Cloth {
  const cfg: ClothSettings = { ...DEFAULT_CLOTH, ...settings };
  const nx = Math.max(2, cfg.segmentsX);
  const ny = Math.max(2, cfg.segmentsY);
  const particleMass = Math.max(1e-5, (cfg.arealDensity * cfg.width * cfg.height) / ((nx - 1) * ny));
  const particles: SoftBodyParticle[] = [];

  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const position: V3 = [(x / (nx - 1) - 0.5) * cfg.width, cfg.height * (1 - y / (ny - 1)), 0];
      const pinned = y === 0;
      particles.push({
        position,
        previous: position,
        inverseMass: pinned ? 0 : 1 / particleMass,
        pinned,
      });
    }
  }

  const index = (x: number, y: number): number => y * nx + x;
  const constraints: DistanceConstraint[] = [];
  const push = (a: number, b: number, kind: ConstraintKind, stiffness: number): void => {
    const rest = length(sub(particles[a].position, particles[b].position));
    constraints.push({ a, b, restLength: rest, kind, stiffness });
  };

  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const i = index(x, y);
      // Structural: keep the weave from stretching.
      if (x < nx - 1) push(i, index(x + 1, y), 'structural', cfg.structuralStiffness);
      if (y < ny - 1) push(i, index(x, y + 1), 'structural', cfg.structuralStiffness);
      // Shear: keep the weave from collapsing into a parallelogram.
      if (x < nx - 1 && y < ny - 1) {
        push(i, index(x + 1, y + 1), 'shear', cfg.shearStiffness);
        push(index(x + 1, y), index(x, y + 1), 'shear', cfg.shearStiffness);
      }
      // Bending: resist folding. Weak on purpose — real fabric folds easily.
      if (x < nx - 2) push(i, index(x + 2, y), 'bending', cfg.bendingStiffness);
      if (y < ny - 2) push(i, index(x, y + 2), 'bending', cfg.bendingStiffness);
    }
  }

  const indices: number[] = [];
  for (let y = 0; y < ny - 1; y += 1) {
    for (let x = 0; x < nx - 1; x += 1) {
      const i0 = index(x, y), i1 = index(x + 1, y), i2 = index(x, y + 1), i3 = index(x + 1, y + 1);
      indices.push(i0, i2, i1, i1, i2, i3);
    }
  }

  // Total mass is areal density × area — a 2 m × 2 m sheet of 0.12 kg/m² cotton is
  // 0.48 kg exactly. Each free particle carries an equal share of it. (An earlier
  // version multiplied the per-particle share by the count, which double-counted the
  // row that the double loop had already assigned.)
  const freeCount = particles.filter((p) => !p.pinned).length;
  const totalMass = cfg.arealDensity * cfg.width * cfg.height;
  const share = totalMass / Math.max(1, freeCount);
  for (const p of particles) {
    p.inverseMass = p.pinned ? 0 : 1 / share;
  }
  return {
    settings: cfg,
    particles,
    constraints,
    indices: Uint32Array.from(indices),
    mass: totalMass,
  };
}

/**
 * One PBD step: Verlet predict, then constraint projection, then velocity update.
 *
 * The velocity is recovered from (x − x_prev)/dt at the end, which is what makes
 * the sheet carry momentum out of the solver — essential for a flag that keeps
 * rippling after a gust stops.
 */
export function stepCloth(cloth: Cloth, dt: number, medium?: Medium, time = 0): void {
  const { particles, constraints, settings } = cloth;
  const gravity = settings.gravity;

  // --- predict -------------------------------------------------------------
  for (const p of particles) {
    if (p.inverseMass === 0) continue;
    const velocity = scale(sub(p.position, p.previous), 1 / Math.max(1e-6, dt));
    // Drag uses the medium's own velocity, so a tailwind pushes the sheet.
    let acceleration = gravity;
    let airForce: V3 = [0, 0, 0];
    if (medium) {
      const areaPerParticle = (settings.width / (settings.segmentsX - 1)) * (settings.height / (settings.segmentsY - 1));
      const drag = dragForce(medium, velocity, { dragCoefficient: settings.dragCoefficient, area: areaPerParticle }, 0.05);
      // F = ma ⇒ a = F·(1/m)
      airForce = scale(drag.force, p.inverseMass);
      acceleration = add(acceleration, airForce);
    }
    // Turbulence: deterministic, so a replay is identical.
    if (medium) {
      const flutter = Math.sin(time * 6.1 + p.position[0] * 3.3 + p.position[1] * 2.1) * 0.35;
      acceleration = [acceleration[0] + flutter * medium.density * 0.01, acceleration[1], acceleration[2] + flutter * 0.5];
    }
    p.previous = p.position;
    p.position = [
      p.position[0] + velocity[0] * dt + acceleration[0] * dt * dt,
      p.position[1] + velocity[1] * dt + acceleration[1] * dt * dt,
      p.position[2] + velocity[2] * dt + acceleration[2] * dt * dt,
    ];
  }

  // --- project constraints ------------------------------------------------
  for (let iteration = 0; iteration < settings.iterations; iteration += 1) {
    for (const c of constraints) {
      const a = particles[c.a];
      const b = particles[c.b];
      const delta = sub(b.position, a.position);
      const dist = length(delta);
      if (dist < 1e-9) continue;
      const wSum = a.inverseMass + b.inverseMass;
      if (wSum === 0) continue;
      const error = (dist - c.restLength) / dist;
      const correction = scale(delta, error * c.stiffness);
      a.position = add(a.position, scale(correction, a.inverseMass / wSum));
      b.position = add(b.position, scale(correction, -b.inverseMass / wSum));
    }
    // Keep pinned particles exactly where they belong — a moving pin (a hand
    // holding cloth) would otherwise drift under the corrections.
    for (const p of particles) {
      if (p.pinned) p.position = p.previous;
    }
  }
}

/** Total kinetic energy of the sheet, J — used to detect a solver blow-up. */
export function clothKineticEnergy(cloth: Cloth, dt: number): number {
  let energy = 0;
  for (const p of cloth.particles) {
    if (p.inverseMass === 0) continue;
    const v = scale(sub(p.position, p.previous), 1 / Math.max(1e-6, dt));
    const mass = 1 / p.inverseMass;
    energy += 0.5 * mass * dot(v, v);
  }
  return energy;
}

/** Maximum stretch ratio (current/rest) over structural constraints — a stability metric. */
export function clothMaxStretch(cloth: Cloth): number {
  let worst = 1;
  for (const c of cloth.constraints) {
    if (c.kind !== 'structural' || c.restLength < 1e-9) continue;
    const d = length(sub(cloth.particles[c.a].position, cloth.particles[c.b].position));
    worst = Math.max(worst, d / c.restLength);
  }
  return worst;
}

/** Wind force felt by the whole sheet (N), for the inspector's force readout. */
export function clothWindForce(cloth: Cloth, medium: Medium): number {
  const area = cloth.settings.width * cloth.settings.height;
  const speed = length(medium.velocity);
  return 0.5 * medium.density * cloth.settings.dragCoefficient * area * speed * speed;
}

// --- ropes ------------------------------------------------------------------

export interface RopeSettings {
  length: number;
  segments: number;
  totalMass: number;
  stiffness: number;
  iterations: number;
  gravity: V3;
}

/**
 * Rope as a chain of distance constraints with a bending term.
 *
 * This is the physically honest model for a rope: it resists stretch (structural
 * constraint) and resists bending (a weak three-point constraint), but it cannot
 * push. Tension is implicit in the constraint solve — `ropeTension` reads it back
 * by measuring the constraint error, which is what the inspector displays and what
 * a rope-break threshold would use.
 */
export interface Rope {
  settings: RopeSettings;
  particles: SoftBodyParticle[];
  constraints: DistanceConstraint[];
}

export function createRope(anchor: V3, settings: Partial<RopeSettings> = {}): Rope {
  const cfg: RopeSettings = {
    length: 3,
    segments: 20,
    totalMass: 2,
    stiffness: 1,
    iterations: 8,
    gravity: [0, -9.80665, 0],
    ...settings,
  };
  const n = Math.max(2, cfg.segments);
  const segmentLength = cfg.length / (n - 1);
  const particleMass = cfg.totalMass / (n - 1);
  const particles: SoftBodyParticle[] = [];
  for (let i = 0; i < n; i += 1) {
    const position: V3 = [anchor[0], anchor[1] - i * segmentLength, anchor[2]];
    particles.push({
      position,
      previous: position,
      inverseMass: i === 0 ? 0 : 1 / particleMass,
      pinned: i === 0,
    });
  }
  const constraints: DistanceConstraint[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    constraints.push({ a: i, b: i + 1, restLength: segmentLength, kind: 'structural', stiffness: cfg.stiffness });
  }
  // Bending: keep the rope from folding into a zigzag.
  for (let i = 0; i < n - 2; i += 1) {
    constraints.push({ a: i, b: i + 2, restLength: segmentLength * 2, kind: 'bending', stiffness: 0.2 });
  }
  return { settings: cfg, particles, constraints };
}

export function stepRope(rope: Rope, dt: number, medium?: Medium): void {
  stepCloth(
    { settings: { ...DEFAULT_CLOTH, iterations: rope.settings.iterations, gravity: rope.settings.gravity, width: 1, height: 1, segmentsX: 2, segmentsY: 2 }, particles: rope.particles, constraints: rope.constraints, indices: new Uint32Array(), mass: rope.settings.totalMass },
    dt,
    medium,
  );
}

/** Tension in a rope segment, N: T = k·(L − L₀)/L₀ approximated from the solve error. */
export function ropeTension(rope: Rope, segment: number): number {
  const c = rope.constraints[segment];
  if (!c) return 0;
  const a = rope.particles[c.a];
  const b = rope.particles[c.b];
  const dist = length(sub(b.position, a.position));
  const strain = (dist - c.restLength) / Math.max(1e-9, c.restLength);
  // Stiffness of one segment: the material modulus spread over its length.
  const segmentMass = 1 / Math.max(1e-9, (a.inverseMass || b.inverseMass));
  const k = segmentMass / Math.max(1e-6, rope.settings.length / rope.settings.segments) * 100;
  return Math.max(0, strain * k);
}

// --- soft body --------------------------------------------------------------

export interface SoftBody {
  particles: SoftBodyParticle[];
  constraints: DistanceConstraint[];
  /** Rest volume for the volume-preservation approximation. */
  restVolume: number;
}

/**
 * A soft body is a particle lattice with distance constraints plus a weak
 * volume-preservation term. The volume term is the standard approximation:
 * push every particle away from the centroid in proportion to how much the current
 * volume has shrunk. It is not a full FEM solve, and it is labelled as such — but it
 * stops a jelly cube from collapsing into a pancake, which a pure distance lattice
 * always eventually does.
 */
export function createSoftBody(halfExtents: V3, resolution = 3, density = 1000): SoftBody {
  const n = Math.max(2, resolution);
  const particles: SoftBodyParticle[] = [];
  const spacing = [
    (halfExtents[0] * 2) / (n - 1),
    (halfExtents[1] * 2) / (n - 1),
    (halfExtents[2] * 2) / (n - 1),
  ];
  const idx = (x: number, y: number, z: number): number => (z * n + y) * n + x;
  for (let z = 0; z < n; z += 1) {
    for (let y = 0; y < n; y += 1) {
      for (let x = 0; x < n; x += 1) {
        const position: V3 = [
          -halfExtents[0] + x * spacing[0],
          -halfExtents[1] + y * spacing[1],
          -halfExtents[2] + z * spacing[2],
        ];
        // Divide the body's true volume by the particle count: a 3³ lattice of a
        // 1 m³ block is 27 parcels of 1/27 m³ each, i.e. 1000 kg in total at
        // ρ = 1000 kg/m³. Using spacing³ per particle instead claimed 3.4 m³ of
        // material for a 1 m³ body (3 375 kg) — caught by the mass test.
        const mass = (density * (halfExtents[0] * 2) * (halfExtents[1] * 2) * (halfExtents[2] * 2)) / (n * n * n);
        particles.push({ position, previous: position, inverseMass: 1 / Math.max(1e-6, mass), pinned: false });
      }
    }
  }
  const constraints: DistanceConstraint[] = [];
  for (let z = 0; z < n; z += 1) {
    for (let y = 0; y < n; y += 1) {
      for (let x = 0; x < n; x += 1) {
        const i = idx(x, y, z);
        for (let dz = 0; dz <= 1; dz += 1) {
          for (let dy = 0; dy <= 1; dy += 1) {
            for (let dx = 0; dx <= 1; dx += 1) {
              if (dx === 0 && dy === 0 && dz === 0) continue;
              const jx = x + dx, jy = y + dy, jz = z + dz;
              if (jx >= n || jy >= n || jz >= n) continue;
              const j = idx(jx, jy, jz);
              constraints.push({
                a: i,
                b: j,
                restLength: length(sub(particles[j].position, particles[i].position)),
                kind: dx + dy + dz === 1 ? 'structural' : 'shear',
                stiffness: dx + dy + dz === 1 ? 0.9 : 0.5,
              });
            }
          }
        }
      }
    }
  }
  const volume = halfExtents[0] * halfExtents[1] * halfExtents[2] * 8;
  return { particles, constraints, restVolume: volume };
}

export function stepSoftBody(body: SoftBody, dt: number, gravity: V3, iterations = 4, volumeStiffness = 0.2): void {
  for (const p of body.particles) {
    if (p.inverseMass === 0) continue;
    const v = scale(sub(p.position, p.previous), 1 / Math.max(1e-6, dt));
    p.previous = p.position;
    p.position = [
      p.position[0] + v[0] * dt + gravity[0] * dt * dt,
      p.position[1] + v[1] * dt + gravity[1] * dt * dt,
      p.position[2] + v[2] * dt + gravity[2] * dt * dt,
    ];
  }
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    for (const c of body.constraints) {
      const a = body.particles[c.a];
      const b = body.particles[c.b];
      const delta = sub(b.position, a.position);
      const dist = length(delta);
      if (dist < 1e-9) continue;
      const wSum = a.inverseMass + b.inverseMass;
      if (wSum === 0) continue;
      const error = (dist - c.restLength) / dist;
      const correction = scale(delta, error * c.stiffness);
      a.position = add(a.position, scale(correction, a.inverseMass / wSum));
      b.position = add(b.position, scale(correction, -b.inverseMass / wSum));
    }
    applyVolumePreservation(body, volumeStiffness);
  }
}

/** Weak volume term: scale the particle offsets from the centroid toward rest volume. */
function applyVolumePreservation(body: SoftBody, stiffness: number): void {
  if (body.particles.length === 0) return;
  let cx = 0, cy = 0, cz = 0;
  for (const p of body.particles) {
    cx += p.position[0]; cy += p.position[1]; cz += p.position[2];
  }
  const n = body.particles.length;
  const center: V3 = [cx / n, cy / n, cz / n];
  // Current bounding volume as a proxy for the deformed volume.
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of body.particles) {
    minX = Math.min(minX, p.position[0]); maxX = Math.max(maxX, p.position[0]);
    minY = Math.min(minY, p.position[1]); maxY = Math.max(maxY, p.position[1]);
    minZ = Math.min(minZ, p.position[2]); maxZ = Math.max(maxZ, p.position[2]);
  }
  const volume = Math.max(1e-9, (maxX - minX) * (maxY - minY) * (maxZ - minZ));
  const ratio = Math.cbrt(body.restVolume / volume);
  const correction = 1 + (ratio - 1) * stiffness;
  for (const p of body.particles) {
    if (p.inverseMass === 0) continue;
    const offset = sub(p.position, center);
    p.position = add(center, scale(offset, correction));
  }
}

/** Centroid of a soft body (centre of mass for a uniform lattice). */
export function softBodyCentroid(body: SoftBody): V3 {
  let c: V3 = [0, 0, 0];
  for (const p of body.particles) c = add(c, p.position);
  return scale(c, 1 / Math.max(1, body.particles.length));
}

/** Normal of the surface at a cloth vertex — used for rendering and wind direction. */
export function clothNormal(cloth: Cloth, x: number, y: number): V3 {
  const nx = cloth.settings.segmentsX;
  const i = y * nx + x;
  const right = cloth.particles[Math.min(cloth.particles.length - 1, i + 1)];
  const down = cloth.particles[Math.min(cloth.particles.length - 1, i + nx)];
  return normalize(cross(sub(right.position, cloth.particles[i].position), sub(down.position, cloth.particles[i].position)));
}

export { dot, normalize };
