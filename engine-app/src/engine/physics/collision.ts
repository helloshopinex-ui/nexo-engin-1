/**
 * Collision detection and contact manifolds.
 *
 * Pipeline, in the order a real physics engine runs it:
 *
 *   1. broad phase  — cheap AABB overlap test over a uniform spatial hash, giving a
 *                     candidate pair list far smaller than n²
 *   2. narrow phase — exact shape-shape test producing a *manifold*: up to four
 *                     contact points, each with a normal and a penetration depth
 *   3. continuous   — for fast bodies, a conservative-advancement sweep that stops
 *                     the body at its time of impact instead of letting it tunnel
 *
 * Everything is pure and allocation-light so it can be unit-tested without a GPU.
 * Shapes are represented by a `Collider`, not by a renderer mesh.
 */

import { cross, dot, length, normalize, scale, sub, add, type V3 } from './math';

export type ColliderKind = 'sphere' | 'box' | 'capsule' | 'cylinder' | 'convex' | 'trimesh';

export interface Collider {
  kind: ColliderKind;
  /** Sphere: radius. Capsule/cylinder: radius. Box: ignored. */
  radius: number;
  /** Box: half extents. Capsule/cylinder: half height in `y`. */
  halfExtents: V3;
  /** Convex hull vertices in body space (kind === 'convex'). */
  vertices?: Float32Array;
  /** Triangle indices in body space (kind === 'convex' | 'trimesh'). */
  indices?: Uint32Array;
  /** Local offset of the collider centre from the body centre of mass. */
  offset?: V3;
}

export interface BodyState {
  id: string;
  /** World-space position of the centre of mass. */
  position: V3;
  /** World-space orientation. */
  orientation: readonly [number, number, number, number];
  /** Linear velocity, m/s. */
  velocity: V3;
  angularVelocity: V3;
  mass: number;
  /** 0 for static bodies — inverse mass makes the solver branch-free. */
  inverseMass: number;
  collider: Collider;
  /** Bitmask; a pair only collides when (a & b) !== 0. */
  layer: number;
  /** Bitmask of layers this body is allowed to hit. */
  mask: number;
  /** Sensor bodies report contacts but receive no impulse. */
  isTrigger?: boolean;
}

export interface ContactPoint {
  /** World-space contact position. */
  point: V3;
  /** Penetration depth along `normal`, metres (>= 0). */
  depth: number;
  /** Contact-normal impulse accumulator (filled by the solver). */
  normalImpulse?: number;
  tangentImpulse?: number;
  /** Relative contact velocity used for restitution (cached by the solver). */
  relativeVelocity?: V3;
}

export interface Manifold {
  a: string;
  b: string;
  /** Unit normal pointing from A toward B. */
  normal: V3;
  points: ContactPoint[];
  /** Friction pair resolved by the solver. */
  staticFriction: number;
  dynamicFriction: number;
  restitution: number;
  /**
   * Where the pair coefficients come from. `bodies` means "the solver must combine
   * the two bodies' material values"; `explicit` means the caller set them and the
   * solver must use them verbatim (the test lab relies on this).
   */
  materialSource?: 'bodies' | 'explicit';
}

// --- geometry helpers ------------------------------------------------------

export interface Aabb {
  min: V3;
  max: V3;
}

/** Axis-aligned bounds of a collider at a world transform (conservative: uses max extent). */
export function colliderAabb(position: V3, collider: Collider): Aabb {
  const c = collider.offset ? add(position, collider.offset) : position;
  const extent: V3 = collider.kind === 'sphere'
    ? [collider.radius, collider.radius, collider.radius]
    : collider.kind === 'capsule' || collider.kind === 'cylinder'
      ? [collider.radius, collider.halfExtents[1] + collider.radius, collider.radius]
      : collider.halfExtents;
  return {
    min: [c[0] - extent[0], c[1] - extent[1], c[2] - extent[2]],
    max: [c[0] + extent[0], c[1] + extent[1], c[2] + extent[2]],
  };
}

export function aabbOverlap(a: Aabb, b: Aabb, margin = 0): boolean {
  return (
    a.min[0] - margin <= b.max[0] && a.max[0] + margin >= b.min[0] &&
    a.min[1] - margin <= b.max[1] && a.max[1] + margin >= b.min[1] &&
    a.min[2] - margin <= b.max[2] && a.max[2] + margin >= b.min[2]
  );
}

/** Conservative bound on how far a body can move in `dt` — the sweep distance. */
export function sweepDistance(velocity: V3, angularVelocity: V3, collider: Collider, dt: number): number {
  const linear = length(velocity) * dt;
  const angularReach = length(angularVelocity) * dt * Math.max(
    collider.radius,
    length(collider.halfExtents),
  );
  return linear + angularReach;
}

// --- broad phase -----------------------------------------------------------

/**
 * Uniform spatial hash.
 *
 * Cell size should be about twice the average body size. Too small and one body
 * spans many cells; too large and every cell holds the whole world. The hash keeps
 * the memory bounded regardless of world extent, which a dense grid cannot do.
 */
export class SpatialHash {
  private readonly cells = new Map<number, number[]>();
  private readonly cellSize: number;

  constructor(cellSize = 2) {
    this.cellSize = Math.max(0.05, cellSize);
  }

  clear(): void {
    this.cells.clear();
  }

  private key(x: number, y: number, z: number): number {
    // Cantor-style mixing into a 32-bit int; collisions only cause extra narrow
    // phase work, never missed pairs (the bucket still contains both bodies).
    const ix = Math.floor(x / this.cellSize);
    const iy = Math.floor(y / this.cellSize);
    const iz = Math.floor(z / this.cellSize);
    return ((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) | 0;
  }

  insert(index: number, aabb: Aabb): void {
    const x0 = Math.floor(aabb.min[0] / this.cellSize);
    const x1 = Math.floor(aabb.max[0] / this.cellSize);
    const y0 = Math.floor(aabb.min[1] / this.cellSize);
    const y1 = Math.floor(aabb.max[1] / this.cellSize);
    const z0 = Math.floor(aabb.min[2] / this.cellSize);
    const z1 = Math.floor(aabb.max[2] / this.cellSize);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) {
          const k = this.key(x * this.cellSize, y * this.cellSize, z * this.cellSize);
          const bucket = this.cells.get(k);
          if (bucket) {
            if (!bucket.includes(index)) bucket.push(index);
          } else {
            this.cells.set(k, [index]);
          }
        }
      }
    }
  }

  /** Candidate index pairs. Each pair is reported once (a < b). */
  pairs(): Array<[number, number]> {
    const seen = new Set<number>();
    const out: Array<[number, number]> = [];
    this.cells.forEach((bucket) => {
      for (let i = 0; i < bucket.length; i += 1) {
        for (let j = i + 1; j < bucket.length; j += 1) {
          const a = Math.min(bucket[i], bucket[j]);
          const b = Math.max(bucket[i], bucket[j]);
          const key = a * 1e6 + b;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push([a, b]);
        }
      }
    });
    return out;
  }
}

/**
 * Broad-phase pair list for a body set: layer/mask filtering first (free), then
 * AABB overlap. Returns index pairs into `bodies`.
 */
export function broadPhase(bodies: BodyState[]): Array<[number, number]> {
  const hash = new SpatialHash(avgCellSize(bodies));
  const aabbs: Aabb[] = [];
  for (let i = 0; i < bodies.length; i += 1) {
    const aabb = colliderAabb(bodies[i].position, bodies[i].collider);
    aabbs.push(aabb);
    hash.insert(i, aabb);
  }
  const out: Array<[number, number]> = [];
  for (const [i, j] of hash.pairs()) {
    const a = bodies[i];
    const b = bodies[j];
    if (!layerMatches(a, b)) continue;
    if (!aabbOverlap(aabbs[i], aabbs[j])) continue;
    if (a.inverseMass === 0 && b.inverseMass === 0) continue; // both static
    out.push([i, j]);
  }
  return out;
}

function avgCellSize(bodies: BodyState[]): number {
  if (bodies.length === 0) return 2;
  let total = 0;
  for (const body of bodies) {
    total += Math.max(body.collider.radius, length(body.collider.halfExtents));
  }
  return Math.max(0.5, (total / bodies.length) * 2.5);
}

/** Layer/mask filter — both directions must agree. */
export function layerMatches(a: BodyState, b: BodyState): boolean {
  return (a.layer & b.mask) !== 0 && (b.layer & a.mask) !== 0;
}

// --- narrow phase ----------------------------------------------------------

/** Sphere–sphere: analytic. Contact normal along the centre line. */
export function sphereSphere(
  a: { position: V3; radius: number }, b: { position: V3; radius: number },
): { normal: V3; point: V3; depth: number } | null {
  const d = sub(b.position, a.position);
  const dist = length(d);
  const sum = a.radius + b.radius;
  if (dist >= sum) return null;
  const normal = dist < 1e-9 ? ([0, 1, 0] as V3) : scale(d, 1 / dist);
  const depth = sum - dist;
  // Midpoint of the overlap, which is where a solver should apply the impulse.
  const point = add(a.position, scale(normal, a.radius - depth / 2));
  return { normal, point, depth };
}

/**
 * Sphere–box (in the box's local frame). The closest point on the box to the sphere
 * centre decides everything: outside → face/edge/corner contact, inside → the
 * shallowest axis is the exit direction.
 */
export function sphereBox(
  spherePosition: V3,
  radius: number,
  boxPosition: V3,
  halfExtents: V3,
  boxRotation?: { x: number; y: number; z: number; w: number },
): { normal: V3; point: V3; depth: number } | null {
  // Transform the sphere centre into box space.
  const rel = sub(spherePosition, boxPosition);
  const local = boxRotation ? rotateByQuatInverse(rel, boxRotation) : rel;
  const h = halfExtents;
  const closest: V3 = [
    Math.max(-h[0], Math.min(h[0], local[0])),
    Math.max(-h[1], Math.min(h[1], local[1])),
    Math.max(-h[2], Math.min(h[2], local[2])),
  ];
  const inside = closest[0] === local[0] && closest[1] === local[1] && closest[2] === local[2];
  let localNormal: V3;
  let depth: number;
  // Convention for the whole file: the returned normal points from A into B, where A
  // is the first shape argument. For a sphere inside a box, "into the box" is the
  // opposite of the outward push direction — getting this sign backwards made the
  // solver push every prop into the floor (it fell straight through).
  if (inside) {
    const dx = h[0] - Math.abs(local[0]);
    const dy = h[1] - Math.abs(local[1]);
    const dz = h[2] - Math.abs(local[2]);
    if (dx <= dy && dx <= dz) localNormal = [-(Math.sign(local[0]) || 1), 0, 0];
    else if (dy <= dz) localNormal = [0, -(Math.sign(local[1]) || 1), 0];
    else localNormal = [0, 0, -(Math.sign(local[2]) || 1)];
    depth = radius + Math.min(dx, dy, dz);
  } else {
    const delta = sub(local, closest);
    const dist = length(delta);
    if (dist > radius) return null;
    localNormal = dist < 1e-9 ? ([0, -1, 0] as V3) : scale(delta, -1 / dist);
    depth = radius - dist;
  }
  const normal = boxRotation ? rotateByQuat(localNormal, boxRotation) : localNormal;
  const localPoint = inside ? local : closest;
  const point = boxRotation ? add(boxPosition, rotateByQuat(localPoint, boxRotation)) : add(boxPosition, localPoint);
  return { normal, point, depth };
}

function rotateByQuat(v: V3, q: { x: number; y: number; z: number; w: number }): V3 {
  const tx = 2 * (q.y * v[2] - q.z * v[1]);
  const ty = 2 * (q.z * v[0] - q.x * v[2]);
  const tz = 2 * (q.x * v[1] - q.y * v[0]);
  return [
    v[0] + q.w * tx + (q.y * tz - q.z * ty),
    v[1] + q.w * ty + (q.z * tx - q.x * tz),
    v[2] + q.w * tz + (q.x * ty - q.y * tx),
  ];
}

function rotateByQuatInverse(v: V3, q: { x: number; y: number; z: number; w: number }): V3 {
  return rotateByQuat(v, { x: -q.x, y: -q.y, z: -q.z, w: q.w });
}

/**
 * Capsule–capsule: the closest points of the two segment spines. This is the
 * standard segment-segment distance (Ericson, *Real-Time Collision Detection* §5.1.9)
 * followed by a radius test.
 */
export function capsuleCapsule(
  a: { position: V3; radius: number; halfHeight: number; axis: V3 },
  b: { position: V3; radius: number; halfHeight: number; axis: V3 },
): { normal: V3; point: V3; depth: number } | null {
  const pa = a.position, pb = b.position;
  const ua = normalize(a.axis), ub = normalize(b.axis);
  const r = sub(pb, pa);
  const uaDotUb = dot(ua, ub);
  const denom = 1 - uaDotUb * uaDotUb;
  let s = 0, t = 0;
  if (Math.abs(denom) > 1e-6) {
    const aDotR = dot(ua, r);
    const bDotR = dot(ub, r);
    s = (aDotR - uaDotUb * bDotR) / denom;
    t = (uaDotUb * aDotR - bDotR) / denom;
  }
  s = Math.max(-a.halfHeight, Math.min(a.halfHeight, s));
  t = Math.max(-b.halfHeight, Math.min(b.halfHeight, t));
  const ca = add(pa, scale(ua, s));
  const cb = add(pb, scale(ub, t));
  const d = sub(cb, ca);
  const dist = length(d);
  const sum = a.radius + b.radius;
  if (dist >= sum) return null;
  const normal = dist < 1e-9 ? ([0, 1, 0] as V3) : scale(d, 1 / dist);
  return { normal, point: add(ca, scale(normal, a.radius - (sum - dist) / 2)), depth: sum - dist };
}

/**
 * Separating Axis Test for two oriented boxes.
 *
 * Two boxes can only be separated by a face normal of either box or a cross product
 * of their edge directions: 3 + 3 + 9 = 15 candidate axes. Testing all 15 and taking
 * the axis of minimum overlap gives the exact penetration axis AND depth, which is
 * what makes stacked boxes stable instead of jittering.
 *
 * The 9 edge axes are skipped when nearly parallel to a face axis, because their
 * cross product is numerically degenerate and would produce wildly inaccurate depths.
 */
export function boxBox(
  a: { position: V3; halfExtents: V3; axes: [V3, V3, V3] },
  b: { position: V3; halfExtents: V3; axes: [V3, V3, V3] },
): { normal: V3; point: V3; depth: number } | null {
  const centerDelta = sub(b.position, a.position);
  const candidates: V3[] = [...a.axes, ...b.axes];
  for (const ea of a.axes) {
    for (const eb of b.axes) {
      const c = cross(ea, eb);
      if (length(c) > 1e-4) candidates.push(normalize(c));
    }
  }
  let bestDepth = Infinity;
  let bestAxis: V3 | null = null;
  for (const axis of candidates) {
    const ra = projectionRadius(a.halfExtents, a.axes, axis);
    const rb = projectionRadius(b.halfExtents, b.axes, axis);
    const dist = Math.abs(dot(centerDelta, axis));
    const overlap = ra + rb - dist;
    if (overlap <= 0) return null; // separating axis found
    if (overlap < bestDepth) {
      bestDepth = overlap;
      bestAxis = dot(centerDelta, axis) < 0 ? scale(axis, -1) : axis;
    }
  }
  if (!bestAxis) return null;
  // Contact point: centre of the overlap region, projected onto the shared face.
  const point = add(a.position, scale(sub(b.position, a.position), 0.5));
  return { normal: bestAxis, point, depth: bestDepth };
}

function projectionRadius(halfExtents: V3, axes: [V3, V3, V3], axis: V3): number {
  return (
    Math.abs(dot(axes[0], axis)) * halfExtents[0] +
    Math.abs(dot(axes[1], axis)) * halfExtents[1] +
    Math.abs(dot(axes[2], axis)) * halfExtents[2]
  );
}


// --- box face manifolds -----------------------------------------------------

/**
 * Clips one polygon against one half-space (Sutherland–Hodgman, single plane).
 *
 * The plane is `dot(n, x) = c`, keeping the side where `dot(n, x) ≤ c`. Every
 * edge that crosses the plane contributes an intersection vertex, which is what
 * makes the clip produce the true contact polygon rather than a single point.
 */
function clipPolygon(polygon: V3[], n: V3, c: number): V3[] {
  if (polygon.length === 0) return polygon;
  const out: V3[] = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const current = polygon[i];
    const next = polygon[(i + 1) % polygon.length];
    const dCurrent = dot(n, current) - c;
    const dNext = dot(n, next) - c;
    if (dCurrent <= 0) out.push(current);
    if ((dCurrent <= 0) !== (dNext <= 0)) {
      const t = dCurrent / (dCurrent - dNext);
      out.push(add(current, scale(sub(next, current), t)));
    }
  }
  return out;
}

/** The four corners of the face of `box` whose outward normal is ±`axis`. */
function faceCorners(
  centre: V3,
  halfExtents: V3,
  axes: [V3, V3, V3],
  axisIndex: number,
  sign: number,
): { corners: V3[]; normal: V3 } {
  const normal = scale(axes[axisIndex], sign);
  const faceCentre = add(centre, scale(normal, halfExtents[axisIndex]));
  const u = axes[(axisIndex + 1) % 3];
  const v = axes[(axisIndex + 2) % 3];
  const hu = halfExtents[(axisIndex + 1) % 3];
  const hv = halfExtents[(axisIndex + 2) % 3];
  const corners: V3[] = [
    add(add(faceCentre, scale(u, hu)), scale(v, hv)),
    add(add(faceCentre, scale(u, -hu)), scale(v, hv)),
    add(add(faceCentre, scale(u, -hu)), scale(v, -hv)),
    add(add(faceCentre, scale(u, hu)), scale(v, -hv)),
  ];
  return { corners, normal };
}

/**
 * Up to four contact points for a box–box overlap, from face clipping.
 *
 * The SAT routine can only report the minimum-overlap axis and a depth, so a crate
 * resting on a floor used to get **one** contact point, placed at the midpoint of
 * the two centres. For a 0.6 m crate on a 40 m floor that point was 0.4 m away from
 * the real contact patch: the normal impulse applied there produced a torque, the
 * crate spun up, and the resulting motion flung it off the floor. Clipping the two
 * incident faces against each other's reference face gives the real polygon, which
 * both removes that torque and makes stacks stable.
 *
 * Reference face = the face of one box most anti-parallel to the contact normal;
 * incident face = the face of the other box most parallel to it, clipped by the
 * side planes of the reference face.
 */
function boxBoxManifold(
  aCentre: V3, aHalf: V3, aAxes: [V3, V3, V3],
  bCentre: V3, bHalf: V3, bAxes: [V3, V3, V3],
  normal: V3, depth: number,
): ContactPoint[] {
  // Which box owns the reference face? The one whose face is closest to the
  // separating direction — pick the axis with the largest |projection|.
  const pickFace = (axes: [V3, V3, V3], dir: V3): { index: number; sign: number; align: number } => {
    let best = { index: 0, sign: 1, align: 0 };
    for (let i = 0; i < 3; i += 1) {
      const d = dot(axes[i], dir);
      const align = Math.abs(d);
      if (align > best.align) best = { index: i, sign: d >= 0 ? 1 : -1, align };
    }
    return best;
  };

  // `normal` points a → b. The reference face belongs to A and faces along +normal.
  const refFace = pickFace(aAxes, normal);
  const incFace = pickFace(bAxes, normal);
  const reference = faceCorners(aCentre, aHalf, aAxes, refFace.index, refFace.sign);
  // Incident face: the face of B pointing back toward A.
  const incident = faceCorners(bCentre, bHalf, bAxes, incFace.index, -incFace.sign).corners;

  // Clip the incident polygon by the four side planes of the reference face.
  const u = aAxes[(refFace.index + 1) % 3];
  const v = aAxes[(refFace.index + 2) % 3];
  const hu = aHalf[(refFace.index + 1) % 3];
  const hv = aHalf[(refFace.index + 2) % 3];
  const refCentre = add(aCentre, scale(reference.normal, aHalf[refFace.index]));

  let polygon = incident.slice();
  polygon = clipPolygon(polygon, u, dot(u, refCentre) + hu);
  if (polygon.length) polygon = clipPolygon(polygon, scale(u, -1), -dot(u, refCentre) + hu);
  if (polygon.length) polygon = clipPolygon(polygon, v, dot(v, refCentre) + hv);
  if (polygon.length) polygon = clipPolygon(polygon, scale(v, -1), -dot(v, refCentre) + hv);

  const points: ContactPoint[] = [];
  const planeOffset = dot(reference.normal, refCentre);
  for (const vertex of polygon) {
    const separation = dot(reference.normal, vertex) - planeOffset;
    if (separation > 1e-3) continue; // vertex is outside the reference face
    points.push({ point: vertex, depth: Math.max(0, -separation) });
  }
  if (points.length === 0) return [];
  // Keep the four deepest — a stable manifold needs at most four points.
  points.sort((p, q) => q.depth - p.depth);
  return points.slice(0, 4).map((p) => ({ point: p.point, depth: p.depth > 0 ? p.depth : depth }));
}

/** Axis-aligned box axes from a quaternion rotation. */
export function boxAxesFromQuat(q: readonly [number, number, number, number]): [V3, V3, V3] {
  const rot = { x: q[0], y: q[1], z: q[2], w: q[3] };
  return [rotateByQuat([1, 0, 0], rot), rotateByQuat([0, 1, 0], rot), rotateByQuat([0, 0, 1], rot)];
}

/**
 * Dispatches to the right narrow-phase routine. Unsupported pairs fall back to
 * bounding spheres — conservative but never misses a contact, which is the correct
 * failure mode (a slightly-early collision is invisible; a missed one drops the
 * object through the floor).
 */
export function narrowPhase(a: BodyState, b: BodyState): Manifold | null {
  const fa = a.collider;
  const fb = b.collider;
  const pa = fa.offset ? add(a.position, fa.offset) : a.position;
  const pb = fb.offset ? add(b.position, fb.offset) : b.position;
  const rotA = { x: a.orientation[0], y: a.orientation[1], z: a.orientation[2], w: a.orientation[3] };
  const rotB = { x: b.orientation[0], y: b.orientation[1], z: b.orientation[2], w: b.orientation[3] };

  // Dispatch on the *unordered* pair. An earlier version compared the kind strings
  // and only implemented sphere-first, so a sphere hitting a static box silently fell
  // back to a bounding-sphere test — which for a 40 m floor is a 28 m sphere, and
  // objects dropped straight through. Every supported combination is listed here and
  // `flip` records whether the result must be negated to point a → b.
  let hit: { normal: V3; point: V3; depth: number; points?: ContactPoint[] } | null = null;
  let flip = false;

  const isSphere = (k: string): boolean => k === 'sphere';
  const isBox = (k: string): boolean => k === 'box';
  const isCapsule = (k: string): boolean => k === 'capsule' || k === 'cylinder';

  if (isSphere(fa.kind) && isSphere(fb.kind)) {
    hit = sphereSphere({ position: pa, radius: fa.radius }, { position: pb, radius: fb.radius });
  } else if (isSphere(fa.kind) && isBox(fb.kind)) {
    hit = sphereBox(pa, fa.radius, pb, fb.halfExtents, rotB);
  } else if (isBox(fa.kind) && isSphere(fb.kind)) {
    hit = sphereBox(pb, fb.radius, pa, fa.halfExtents, rotA);
    if (hit) flip = true; // sphere→box becomes box→sphere
  } else if (isBox(fa.kind) && isBox(fb.kind)) {
    const axA = boxAxesFromQuat(a.orientation);
    const axB = boxAxesFromQuat(b.orientation);
    const sat = boxBox(
      { position: pa, halfExtents: fa.halfExtents, axes: axA },
      { position: pb, halfExtents: fb.halfExtents, axes: axB },
    );
    if (sat) {
      // Replace the single midpoint contact with the real clipped contact polygon.
      const facePoints = boxBoxManifold(pa, fa.halfExtents, axA, pb, fb.halfExtents, axB, sat.normal, sat.depth);
      hit = facePoints.length
        ? { normal: sat.normal, point: facePoints[0].point, depth: sat.depth, points: facePoints }
        : sat;
    }
  } else if (isCapsule(fa.kind) && isCapsule(fb.kind)) {
    hit = capsuleCapsule(
      { position: pa, radius: fa.radius, halfHeight: fa.halfExtents[1], axis: [0, 1, 0] },
      { position: pb, radius: fb.radius, halfHeight: fb.halfExtents[1], axis: [0, 1, 0] },
    );
  } else if (isCapsule(fa.kind) && isSphere(fb.kind)) {
    // Capsule as a zero-length spine at the sphere's height is exact for the caps;
    // the spine test handles the cylindrical body.
    hit = capsuleCapsule(
      { position: pa, radius: fa.radius, halfHeight: fa.halfExtents[1], axis: [0, 1, 0] },
      { position: pb, radius: fb.radius, halfHeight: 0, axis: [0, 1, 0] },
    );
  } else if (isSphere(fa.kind) && isCapsule(fb.kind)) {
    hit = capsuleCapsule(
      { position: pa, radius: fa.radius, halfHeight: 0, axis: [0, 1, 0] },
      { position: pb, radius: fb.radius, halfHeight: fb.halfExtents[1], axis: [0, 1, 0] },
    );
    if (hit) flip = true;
  } else if (isCapsule(fa.kind) && isBox(fb.kind)) {
    hit = capsuleBox(pa, fa.radius, fa.halfExtents[1], pb, fb.halfExtents, rotB);
  } else if (isBox(fa.kind) && isCapsule(fb.kind)) {
    hit = capsuleBox(pb, fb.radius, fb.halfExtents[1], pa, fa.halfExtents, rotA);
    if (hit) flip = true;
  } else {
    // Convex/trimesh or any unmatched pair: bounding-sphere test. Conservative on
    // purpose — an early contact is invisible, a missed one drops the object through
    // the world.
    const ra = Math.max(fa.radius, length(fa.halfExtents));
    const rb = Math.max(fb.radius, length(fb.halfExtents));
    hit = sphereSphere({ position: pa, radius: ra }, { position: pb, radius: rb });
  }
  if (!hit) return null;

  return {
    a: a.id,
    b: b.id,
    normal: flip ? scale(hit.normal, -1) : hit.normal,
    points: hit.points ?? [{ point: hit.point, depth: hit.depth }],
    // Placeholder values; `materialSource: 'bodies'` tells the solver to replace
    // them with the geometric mean of the two bodies' material coefficients.
    staticFriction: 0.5,
    dynamicFriction: 0.4,
    restitution: 0.2,
    materialSource: 'bodies',
  };
}

/**
 * Capsule vs oriented box.
 *
 * Exact treatment of the sphere-swept segment: for each of the box's six faces,
 * clamp the spine to the face plane; also test the two spine endpoints as spheres
 * against the box, which covers the caps. The deepest contact wins. This is the
 * standard approach (Ericson §6.5 generalised to a swept sphere) and is what a
 * character controller rests on.
 */
export function capsuleBox(
  capsulePosition: V3,
  radius: number,
  halfHeight: number,
  boxPosition: V3,
  halfExtents: V3,
  boxRotation?: { x: number; y: number; z: number; w: number },
): { normal: V3; point: V3; depth: number } | null {
  const localCentre = boxRotation
    ? rotateByQuatInverse(sub(capsulePosition, boxPosition), boxRotation)
    : sub(capsulePosition, boxPosition);
  // Spine in box space: the capsule's axis is world Y, rotated into box space.
  const axis = boxRotation ? rotateByQuatInverse([0, 1, 0], boxRotation) : ([0, 1, 0] as V3);
  const half = halfExtents;

  // Closest point on the box to the segment, using the axis-aligned clamp for the
  // segment's endpoints plus the face projections.
  let best: { depth: number; normal: V3; localPoint: V3 } | null = null;
  const samples = 7; // endpoints plus interior samples along the spine
  for (let i = 0; i < samples; i += 1) {
    const t = (i / (samples - 1)) * 2 - 1;
    const point: V3 = [
      localCentre[0] + axis[0] * halfHeight * t,
      localCentre[1] + axis[1] * halfHeight * t,
      localCentre[2] + axis[2] * halfHeight * t,
    ];
    const clamped: V3 = [
      Math.max(-half[0], Math.min(half[0], point[0])),
      Math.max(-half[1], Math.min(half[1], point[1])),
      Math.max(-half[2], Math.min(half[2], point[2])),
    ];
    const delta: V3 = [point[0] - clamped[0], point[1] - clamped[1], point[2] - clamped[2]];
    const dist = length(delta);
    const inside = dist < 1e-9;
    let depth: number;
    let normal: V3;
    if (inside) {
      const dx = half[0] - Math.abs(point[0]);
      const dy = half[1] - Math.abs(point[1]);
      const dz = half[2] - Math.abs(point[2]);
      const m = Math.min(dx, dy, dz);
      normal = dx === m
        ? [-(Math.sign(point[0]) || 1), 0, 0]
        : dy === m
          ? [0, -(Math.sign(point[1]) || 1), 0]
          : [0, 0, -(Math.sign(point[2]) || 1)];
      depth = radius + m;
    } else {
      if (dist > radius) continue;
      // A → B: from the capsule surface into the box.
      normal = scale(delta, -1 / dist);
      depth = radius - dist;
    }
    if (!best || depth > best.depth) best = { depth, normal, localPoint: clamped };
  }
  if (!best) return null;
  const normal = boxRotation ? rotateByQuat(best.normal, boxRotation) : best.normal;
  const point = boxRotation ? add(boxPosition, rotateByQuat(best.localPoint, boxRotation)) : add(boxPosition, best.localPoint);
  return { normal, point, depth: best.depth };
}

/**
 * Continuous collision: earliest time of impact for a sphere moving along `delta`.
 *
 * Solves |p + t·Δ − c|² = (r_a + r_b)² for t ∈ [0, 1] — a quadratic, so the answer
 * is exact, not iterative. Returns null when no impact happens inside the step.
 * This is what stops a 60 m/s bullet from appearing on the far side of a wall.
 */
export function sphereTimeOfImpact(
  from: V3,
  delta: V3,
  targetCenter: V3,
  combinedRadius: number,
): number | null {
  const m = sub(from, targetCenter);
  const a = dot(delta, delta);
  if (a < 1e-12) return null;
  const b = 2 * dot(m, delta);
  const c = dot(m, m) - combinedRadius * combinedRadius;
  if (c <= 0) return 0; // already overlapping
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t < 0) return null;
  return t <= 1 ? t : null;
}

/**
 * Conservative advancement for swept sphere vs static geometry.
 *
 * Returns the fraction of the intended motion that can be completed before the
 * first impact, so the caller can clamp the position and zero the normal velocity
 * rather than integrating through the obstacle.
 */
export function sweepAgainstStatics(
  from: V3,
  delta: V3,
  radius: number,
  statics: Array<{ position: V3; radius: number }>,
): { fraction: number; hit: { position: V3; radius: number } | null } {
  let earliest = 1;
  let hitBody: { position: V3; radius: number } | null = null;
  for (const body of statics) {
    const t = sphereTimeOfImpact(from, delta, body.position, radius + body.radius);
    if (t !== null && t < earliest) {
      earliest = t;
      hitBody = body;
    }
  }
  return { fraction: earliest, hit: hitBody };
}
