/**
 * LOD distance planning — the pure half of automatic level-of-detail.
 *
 * Kept free of Babylon so it can be unit-tested without a GPU. `autoLod.ts` wires
 * these decisions to real meshes.
 *
 * The rule that matters in practice: switching distance must be a function of the
 * object's *screen size*, not a fixed metre value. A 40 m building should keep full
 * detail far further away than a 1 m crate, otherwise the crate burns polygons it
 * cannot show and the building pops early. We scale by the bounding radius, which
 * is the cheapest robust proxy for screen coverage given a fixed FOV.
 */

export interface LodPlanInput {
  /** Bounding-sphere radius of the mesh in world units. */
  radius: number;
  /** Triangle count of the authored (level 0) mesh. */
  triangles: number;
  /** Ratios to build, nearest first. */
  ratios?: number[];
  /** Distance at which level 1 takes over, for the reference radius. */
  baseSwitch?: number;
  /** Reference radius that `baseSwitch` was tuned for. */
  referenceRadius?: number;
  /** Camera far plane — levels never switch past it. */
  farPlane?: number;
  /** Quality scale: lower means "switch sooner" (cheaper). */
  qualityScale?: number;
}

export interface LodSlot {
  ratio: number;
  /** Camera distance at which this level becomes active (0 for level 0). */
  distance: number;
  /** Triangle count this level is expected to draw. */
  triangles: number;
}

/** Threshold below which simplifying is not worth the memory (draw calls dominate). */
export const LOD_MIN_TRIANGLES = 400;

/**
 * Computes the switch distances for a mesh.
 *
 * Distances grow with radius so that every level spans a similar band of *screen*
 * space. The bands are geometric rather than linear: perceived detail falls off
 * roughly logarithmically with distance, and geometric bands avoid the situation
 * where a level is only visible in a 2 m sliver of space.
 */
export function planLod(input: LodPlanInput): LodSlot[] {
  const ratios = (input.ratios ?? [1, 0.5, 0.25, 0.08])
    .filter((r) => r > 0 && r <= 1)
    .sort((a, b) => b - a);
  const radius = Math.max(0.05, input.radius);
  const reference = Math.max(0.05, input.referenceRadius ?? 1);
  const baseSwitch = input.baseSwitch ?? 24;
  const qualityScale = input.qualityScale ?? 1;
  const farPlane = input.farPlane ?? 1000;
  // Small objects: levels start closer but still beyond the point where the detail
  // is visible. Large objects: proportional to radius so bands stay comparable.
  const scale = Math.max(0.25, Math.min(4, radius / reference)) * qualityScale;
  const first = Math.max(radius * 1.5, baseSwitch * scale);

  const slots: LodSlot[] = [];
  let distance = 0;
  for (let i = 0; i < ratios.length; i += 1) {
    if (i > 0) {
      distance = i === 1 ? first : slots[i - 1].distance * 1.9;
      // Past the far plane an LOD level can never be seen: collapse them so we do
      // not pay memory for geometry that no camera distance can reach.
      if (distance > farPlane) break;
    }
    slots.push({
      ratio: ratios[i],
      distance: Math.round(distance * 100) / 100,
      triangles: Math.max(0, Math.round(input.triangles * ratios[i])),
    });
  }
  return slots;
}

/**
 * Picks the level for a distance. `distances[i]` is the switch point INTO level i.
 * Returns 0 when inside the first threshold, which is the authored mesh.
 */
export function lodLevelFor(distance: number, distances: number[]): number {
  let level = 0;
  for (let i = 1; i < distances.length; i += 1) {
    if (distance >= distances[i]) level = i;
    else break;
  }
  return level;
}

/** Total triangle saving of a chain, as a fraction of the authored mesh. */
export function lodSaving(slots: LodSlot[]): number {
  if (slots.length === 0 || slots[0].triangles === 0) return 0;
  const worst = slots[slots.length - 1].triangles;
  return 1 - worst / slots[0].triangles;
}

/** True when a mesh is worth an LOD chain at all. */
export function worthLod(triangles: number, minTriangles = LOD_MIN_TRIANGLES): boolean {
  return triangles >= minTriangles;
}
