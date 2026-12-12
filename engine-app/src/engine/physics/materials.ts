/**
 * Physical material properties.
 *
 * These are real engineering values, not tuning knobs invented for a game:
 * densities come from standard tables (kg/m³ at room temperature), thermal
 * properties from materials handbooks, and friction coefficients from the
 * widely-published dry-contact ranges. Ranges are given where the literature
 * disagrees, with the value we pick noted in the comment.
 *
 * Friction coefficients are a *pairwise* property in reality (steel-on-ice differs
 * from rubber-on-ice). We store a nominal value per material and combine pairs with
 * the geometric mean — the standard approximation used by every rigid-body engine
 * since Coulomb friction cannot be tabulated for every combination.
 */

export interface MaterialPhysics {
  id: string;
  label: string;
  /** Density at room temperature, kg/m³. */
  density: number;
  /** Dry static (starting) friction coefficient μs, dimensionless. */
  staticFriction: number;
  /** Dry kinetic (sliding) friction coefficient μk, dimensionless. */
  dynamicFriction: number;
  /** Rolling resistance coefficient (dimensionless, ≈0.01–0.1 for real tyres). */
  rollingFriction: number;
  /** Coefficient of restitution e ∈ [0, 1] — the fraction of normal speed returned. */
  restitution: number;
  /** Young's modulus, Pa — stiffness of the bulk material. */
  elasticity: number;
  /** Mohs hardness, dimensionless (1 talc … 10 diamond). */
  hardness: number;
  /** Thermal conductivity k, W·m⁻¹·K⁻¹. */
  thermalConductivity: number;
  /** Specific heat capacity c, J·kg⁻¹·K⁻¹. */
  specificHeat: number;
  /** Arithmetic mean roughness Ra, micrometres. */
  roughness: number;
  /** Linear thermal expansion coefficient α, 10⁻⁶ K⁻¹. */
  thermalExpansion: number;
  /** Emissivity ε for radiative cooling, dimensionless. */
  emissivity: number;
  /** Index of refraction (1.0 = opaque diffuse surface). */
  ior: number;
}

function mat(
  id: string,
  label: string,
  density: number,
  friction: [number, number],
  restitution: number,
  extra: Partial<MaterialPhysics> = {},
): MaterialPhysics {
  return {
    id,
    label,
    density,
    staticFriction: friction[0],
    dynamicFriction: friction[1],
    rollingFriction: extra.rollingFriction ?? 0.02,
    restitution,
    elasticity: extra.elasticity ?? 200e9,
    hardness: extra.hardness ?? 5,
    thermalConductivity: extra.thermalConductivity ?? 50,
    specificHeat: extra.specificHeat ?? 500,
    roughness: extra.roughness ?? 2,
    thermalExpansion: extra.thermalExpansion ?? 12,
    emissivity: extra.emissivity ?? 0.9,
    ior: extra.ior ?? 1,
  };
}

/**
 * Presets. Friction notation [μs, μk] against a *typical* dry counterpart
 * (steel-on-steel where the material is steel, and so on).
 */
export const MATERIALS: MaterialPhysics[] = [
  mat('steel', 'Steel', 7850, [0.74, 0.57], 0.6, {
    elasticity: 200e9, hardness: 5.5, thermalConductivity: 50, specificHeat: 490,
    roughness: 1.6, thermalExpansion: 12, emissivity: 0.3, ior: 2.5, rollingFriction: 0.01,
  }),
  mat('aluminium', 'Aluminium', 2700, [0.61, 0.47], 0.55, {
    elasticity: 69e9, hardness: 2.75, thermalConductivity: 237, specificHeat: 897,
    roughness: 1.2, thermalExpansion: 23, emissivity: 0.09, ior: 1.44, rollingFriction: 0.01,
  }),
  mat('wood', 'Wood (oak)', 700, [0.55, 0.4], 0.55, {
    elasticity: 11e9, hardness: 3.5, thermalConductivity: 0.17, specificHeat: 1700,
    roughness: 8, thermalExpansion: 5, emissivity: 0.9, ior: 1.5, rollingFriction: 0.04,
  }),
  mat('concrete', 'Concrete', 2400, [0.8, 0.62], 0.3, {
    elasticity: 30e9, hardness: 6, thermalConductivity: 1.7, specificHeat: 880,
    roughness: 40, thermalExpansion: 12, emissivity: 0.94, rollingFriction: 0.05,
  }),
  mat('glass', 'Glass', 2500, [0.4, 0.4], 0.55, {
    elasticity: 70e9, hardness: 5.5, thermalConductivity: 0.96, specificHeat: 840,
    roughness: 0.2, thermalExpansion: 9, emissivity: 0.92, ior: 1.52, rollingFriction: 0.01,
  }),
  mat('rubber', 'Rubber', 1100, [0.9, 0.8], 0.8, {
    elasticity: 0.05e9, hardness: 1.5, thermalConductivity: 0.15, specificHeat: 2000,
    roughness: 5, thermalExpansion: 200, emissivity: 0.95, rollingFriction: 0.012,
  }),
  mat('plastic', 'Plastic (ABS)', 1040, [0.5, 0.4], 0.5, {
    elasticity: 2.3e9, hardness: 2, thermalConductivity: 0.19, specificHeat: 1500,
    roughness: 3, thermalExpansion: 90, emissivity: 0.9, ior: 1.54, rollingFriction: 0.02,
  }),
  mat('sand', 'Sand (loose)', 1600, [0.6, 0.45], 0.1, {
    elasticity: 0.05e9, hardness: 6, thermalConductivity: 0.35, specificHeat: 830,
    roughness: 120, thermalExpansion: 12, emissivity: 0.9, rollingFriction: 0.18,
  }),
  mat('soil', 'Soil (compacted)', 1500, [0.65, 0.5], 0.15, {
    elasticity: 0.1e9, hardness: 3, thermalConductivity: 0.5, specificHeat: 1200,
    roughness: 200, thermalExpansion: 10, emissivity: 0.95, rollingFriction: 0.12,
  }),
  mat('stone', 'Stone (granite)', 2700, [0.72, 0.6], 0.25, {
    elasticity: 50e9, hardness: 6.5, thermalConductivity: 2.9, specificHeat: 790,
    roughness: 30, thermalExpansion: 8, emissivity: 0.88, rollingFriction: 0.06,
  }),
  mat('ice', 'Ice', 917, [0.1, 0.03], 0.1, {
    elasticity: 9e9, hardness: 1.5, thermalConductivity: 2.22, specificHeat: 2050,
    roughness: 10, thermalExpansion: 50, emissivity: 0.97, ior: 1.31, rollingFriction: 0.005,
  }),
  mat('water', 'Water (liquid)', 998, [0.0, 0.0], 0.0, {
    elasticity: 2.2e9, hardness: 0, thermalConductivity: 0.6, specificHeat: 4182,
    roughness: 0, thermalExpansion: 210, emissivity: 0.96, ior: 1.333, rollingFriction: 0,
  }),
];

const BY_ID = new Map(MATERIALS.map((m) => [m.id, m]));

/** Material by id, falling back to concrete so a bad document cannot crash the solver. */
export function materialById(id: string | undefined | null): MaterialPhysics {
  return (id ? BY_ID.get(id) : undefined) ?? BY_ID.get('concrete')!;
}

/**
 * Pairwise friction: geometric mean of the two materials' coefficients. This is
 * the standard approximation; it keeps "icy metal on ice slides" true without a
 * full pairwise table, and it can never exceed the rougher surface's value.
 */
export function combinedFriction(a: MaterialPhysics, b: MaterialPhysics): { static: number; dynamic: number } {
  return {
    static: Math.sqrt(a.staticFriction * b.staticFriction),
    dynamic: Math.sqrt(a.dynamicFriction * b.dynamicFriction),
  };
}

/** Pairwise restitution: the lower of the two, matching Inelastic-contact models. */
export function combinedRestitution(a: MaterialPhysics, b: MaterialPhysics): number {
  return Math.min(a.restitution, b.restitution);
}

/**
 * Volume of a shape in m³, used to derive mass from density. These are the exact
 * analytic formulas for the primitives the engine supports; convex hulls use their
 * bounding volume scaled down, which the caller must state as an estimate.
 */
export function shapeVolume(
  shape: 'sphere' | 'box' | 'capsule' | 'cylinder' | 'convex' | 'trimesh',
  size: { radius?: number; halfExtents?: readonly [number, number, number]; height?: number },
): number {
  const PI = Math.PI;
  switch (shape) {
    case 'sphere': {
      const r = size.radius ?? 0.5;
      return (4 / 3) * PI * r * r * r;
    }
    case 'box': {
      const h = size.halfExtents ?? [0.5, 0.5, 0.5];
      return 8 * h[0] * h[1] * h[2];
    }
    case 'capsule': {
      // cylinder of height h plus two hemispherical caps of radius r
      const r = size.radius ?? 0.35;
      const h = size.height ?? 1.8;
      return PI * r * r * h + (4 / 3) * PI * r * r * r;
    }
    case 'cylinder': {
      const r = size.radius ?? 0.5;
      const h = size.height ?? 1;
      return PI * r * r * h;
    }
    default: {
      const h = size.halfExtents ?? [0.5, 0.5, 0.5];
      // Convex/trimesh: bounding box × 0.6 packing factor (typical for solids).
      return 8 * h[0] * h[1] * h[2] * 0.6;
    }
  }
}

/** Mass from density and volume — kg = kg/m³ × m³. */
export function massFromDensity(density: number, volume: number): number {
  return Math.max(0.001, density * Math.max(0, volume));
}
