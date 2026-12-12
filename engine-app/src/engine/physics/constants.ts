/**
 * Physical constants and unit conventions.
 *
 * Every number in the simulation is SI: metres, kilograms, seconds, newtons,
 * joules, kelvin. Nothing in the physics modules carries a "game unit". Where the
 * renderer needs different units (Babylon positions are metres, which matches) the
 * conversion is explicit and lives at the boundary, not sprinkled through the maths.
 *
 * Sources are noted per constant; these are the CODATA / SI 2019 values.
 */

/** Newtonian constant of gravitation, m³·kg⁻¹·s⁻² (CODATA 2018). */
export const G = 6.6743e-11;

/** Standard gravity, m/s² — the exact conventional value of the standard acceleration. */
export const STANDARD_GRAVITY = 9.80665;

/** Mean radius of Earth, m (IUGG mean radius). */
export const EARTH_RADIUS = 6_371_008.8;

/** Mass of Earth, kg. */
export const EARTH_MASS = 5.9722e24;

/** Sea-level air density at 15 °C, kg/m³ (ISA sea level). */
export const AIR_DENSITY_SEA_LEVEL = 1.225;

/** Density of liquid water at 4 °C, kg/m³ — the maximum-density point. */
export const WATER_DENSITY = 998.2;

/** Density of fresh water at 20 °C, kg/m³ — the usual value in engineering tables. */
export const WATER_DENSITY_20C = 998.2071;

/** Sea water density, kg/m³ (≈3.5 % salinity). */
export const SEAWATER_DENSITY = 1025;

/** Specific gas constant for dry air, J·kg⁻¹·K⁻¹. */
export const R_DRY_AIR = 287.05;

/** Ratio of specific heats for dry air (dimensionless). */
export const GAMMA_AIR = 1.4;

/** Stefan–Boltzmann constant, W·m⁻²·K⁻⁴. */
export const STEFAN_BOLTZMANN = 5.670374419e-8;

/** Absolute zero in Celsius, °C. */
export const CELSIUS_ZERO_K = 273.15;

/**
 * Planetary gravity presets. Values are surface g in m/s²; a preset is only ever a
 * starting point, the gravity field recomputes g from mass and radius when the user
 * asks for a real body (see `gravityFieldForBody`).
 */
export interface PlanetPreset {
  id: string;
  label: string;
  massKg: number;
  radiusM: number;
  /** Surface gravity computed from G·M/R², m/s². */
  surfaceG: number;
  atmosphereDensity: number;
}

function planet(id: string, label: string, massKg: number, radiusM: number, atmosphereDensity: number): PlanetPreset {
  return { id, label, massKg, radiusM, atmosphereDensity, surfaceG: (G * massKg) / (radiusM * radiusM) };
}

export const PLANETS: PlanetPreset[] = [
  planet('earth', 'Earth', EARTH_MASS, EARTH_RADIUS, AIR_DENSITY_SEA_LEVEL),
  planet('moon', 'Moon', 7.342e22, 1_737_400, 0),
  planet('mars', 'Mars', 6.4171e23, 3_389_500, 0.02),
  planet('jupiter', 'Jupiter', 1.8982e27, 69_911_000, 0.16),
  planet('titan', 'Titan', 1.3452e23, 2_574_730, 5.3),
  planet('venus', 'Venus', 4.8675e24, 6_051_800, 65),
];

// --- unit conversion -------------------------------------------------------
// The editor lets people type centimetres, km/h, °C or PSI. These helpers are the
// ONLY place where a non-SI number is allowed to enter the simulation.

export const UNIT = {
  m: 1,
  cm: 0.01,
  mm: 0.001,
  km: 1000,
  inch: 0.0254,
  ft: 0.3048,
  mile: 1609.344,
  g: 1,
  kg: 1,
  tonne: 1000,
  lb: 0.45359237,
  ms: 0.001,
  kmh: 1 / 3.6,
  mph: 0.44704,
  N: 1,
  kN: 1000,
  J: 1,
  kJ: 1000,
  kcal: 4184,
  W: 1,
  kW: 1000,
  hp: 745.6998715822702,
  Pa: 1,
  kPa: 1000,
  bar: 100_000,
  atm: 101_325,
  psi: 6894.757293168361,
  K: 1,
} as const;

export function celsiusToKelvin(c: number): number {
  return c + CELSIUS_ZERO_K;
}

export function kelvinToCelsius(k: number): number {
  return k - CELSIUS_ZERO_K;
}

/** Converts a value in `from` units into SI for the given dimension. */
export function toSI(value: number, factor: number): number {
  return value * factor;
}

/**
 * Squared distance with a guard against the r² = 0 singularity in Newtonian
 * gravitation. The softening length is a standard technique (used in N-body
 * simulation) that keeps the force finite without changing it at realistic
 * separations: at r ≫ ε the result is identical to F = Gm₁m₂/r².
 */
export function softenedRadiusSquared(dx: number, dy: number, dz: number, epsilon = 0.01): number {
  return dx * dx + dy * dy + dz * dz + epsilon * epsilon;
}
