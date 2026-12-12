/**
 * Physical sun / sky model.
 *
 * One source of truth for "where is the sun and how bright is it", shared by
 * the sky dome, the directional light, the IBL probe and the water sim. Kept
 * free of Babylon imports so the buoyancy solver and unit tests can use it.
 *
 * Units follow the usual physically-based conventions:
 *   - `direction` points *from* the sun *towards* the scene (light travel dir),
 *   - `lux` is illuminance on a plane perpendicular to the sun,
 *   - `color` is the linear RGB of the direct beam after atmospheric
 *     extinction (Kasten–Young air mass + Rayleigh/Mie terms).
 */

export interface SunState {
  /** Unit vector from the sun toward the ground. */
  direction: [number, number, number];
  /** Unit vector pointing at the sun (camera/specular side). */
  toSun: [number, number, number];
  elevationDeg: number;
  azimuthDeg: number;
  /** Illuminance on a sun-facing surface, in lux. */
  lux: number;
  /** Linear beam colour, normalised to a unit peak channel. */
  color: [number, number, number];
  /** 0 at night, 1 with the sun at zenith — drives sky/ambient scaling. */
  dayFactor: number;
  /** 1 while the sun is below the horizon (moon replaces the sun). */
  isNight: boolean;
  kelvin: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const DEG = Math.PI / 180;

/**
 * Planckian locus approximation (Kim et al. 2002), valid 1667K–25000K.
 * Returns linear-ish sRGB primaries normalised so max(channel) = 1.
 */
export function kelvinToColor(kelvin: number): [number, number, number] {
  const t = Math.max(1667, Math.min(25000, kelvin)) / 100;
  let r: number;
  let g: number;
  let b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  }
  if (t >= 66) b = 255;
  else if (t <= 19) b = 0;
  else b = 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const out: [number, number, number] = [
    clamp01(r / 255),
    clamp01(g / 255),
    clamp01(b / 255),
  ];
  const peak = Math.max(out[0], out[1], out[2]) || 1;
  return [out[0] / peak, out[1] / peak, out[2] / peak];
}

/**
 * Relative air mass for a given elevation (Kasten & Young 1989). Goes to ~38
 * at the horizon, which is what gives sunset its heavy warm extinction.
 */
export function airMass(elevationDeg: number): number {
  const e = Math.max(-1.5, Math.min(90, elevationDeg));
  return 1 / (Math.sin(e * DEG) + 0.50572 * Math.pow(e + 6.07995, -1.6364));
}

/**
 * Atmospheric transmittance for the direct beam. Optical depths are the usual
 * sea-level Rayleigh/Mie values scaled to an RGB triplet; the result is
 * normalised so the peak channel keeps full energy (the illuminance comes from
 * `lux`, this only tints).
 */
export function beamTransmittance(elevationDeg: number, turbidity = 1): [number, number, number] {
  const m = airMass(elevationDeg);
  const tau: [number, number, number] = [0.0458 * turbidity, 0.0756 * turbidity, 0.1534 * turbidity];
  const t: [number, number, number] = [
    Math.exp(-tau[0] * m),
    Math.exp(-tau[1] * m),
    Math.exp(-tau[2] * m),
  ];
  const peak = Math.max(t[0], t[1], t[2]) || 1;
  return [t[0] / peak, t[1] / peak, t[2] / peak];
}

export interface SunInput {
  /** 0..24 hour of day. */
  timeOfDay: number;
  /** Degrees, clockwise from +X, when `anchor` is enabled. */
  azimuth?: number;
  /** Degrees above the horizon, when `anchor` is enabled. */
  elevation?: number;
  anchor?: boolean;
  /** Colour temperature of the beam at noon, in kelvin. */
  kelvin?: number;
  /** Clear-sky illuminance with the sun overhead, in lux. */
  lux?: number;
}

/**
 * Computes the full sun state for a time of day (or an explicit anchor).
 *
 * The ephemeris is deliberately simple but self-consistent: the sun rises at
 * 06:00, peaks at 12:00 and sets at 18:00, travelling along a tilted east–west
 * arc so shadows sweep across the scene the way they do outdoors.
 */
export function computeSun(input: SunInput): SunState {
  const hour = ((input.timeOfDay % 24) + 24) % 24;
  let elevation: number;
  let azimuth: number;
  if (input.anchor && input.elevation !== undefined) {
    elevation = Math.max(-89, Math.min(89.9, input.elevation));
    azimuth = input.azimuth ?? 135;
  } else {
    // -90° at midnight, +90° at noon.
    const t = ((hour - 6) / 12) * Math.PI;
    elevation = Math.sin(t) * 90;
    // Azimuth sweeps 90° (east) → 180° (south) → 270° (west).
    azimuth = 90 + (hour < 12 ? 90 : 90) * ((hour - 6) / 12);
  }

  const el = elevation * DEG;
  const az = azimuth * DEG;
  const toSun: [number, number, number] = [
    Math.cos(el) * Math.cos(az),
    Math.sin(el),
    Math.cos(el) * Math.sin(az),
  ];
  const direction: [number, number, number] = [-toSun[0], -toSun[1], -toSun[2]];

  const daylight = clamp01(Math.sin(Math.max(-6, Math.min(90, elevation)) * DEG));
  const dayFactor = clamp01((elevation + 2) / 12) * 0.35 + daylight * 0.65;
  const isNight = elevation < -3;

  // Beam illuminance: full clear-sky lux scaled by the air mass the light has
  // to punch through, with the classic 1/sin(elevation) thickening near the
  // horizon already folded into `airTransmittance`.
  const clearLux = input.lux ?? 108000;
  // Kasten–Young air mass at 46° is ~1.4, so this lands a mid-morning tropical
  // sun near 65 klux — bright, but not so hot that surfaces clip.
  const extinction = Math.exp(-0.16 * (airMass(elevation) - 1));
  const lux = isNight ? 0 : clearLux * clamp01(extinction) * clamp01(Math.sin(Math.max(0, elevation) * DEG) * 1.02);

  // The beam reddens as it grazes the atmosphere; the user's kelvin sets the
  // hue at high sun, and the transmittance pulls it toward amber at low sun.
  const baseKelvin = input.kelvin ?? 5800;
  // High sun keeps its nominal kelvin; the beam only reddens as it nears the
  // horizon, which is where the low-elevation transmittance takes over anyway.
  const effectiveKelvin = isNight ? 4200 : baseKelvin * (0.9 + 0.1 * clamp01(daylight));
  const planck = kelvinToColor(effectiveKelvin);
  const tint = beamTransmittance(elevation);
  const color: [number, number, number] = [
    planck[0] * tint[0],
    planck[1] * tint[1] * 0.985,
    planck[2] * tint[2] * 0.92,
  ];
  const peak = Math.max(color[0], color[1], color[2]) || 1;

  return {
    direction,
    toSun,
    elevationDeg: elevation,
    azimuthDeg: azimuth,
    lux,
    color: [color[0] / peak, color[1] / peak, color[2] / peak],
    dayFactor,
    isNight,
    kelvin: effectiveKelvin,
  };
}

/**
 * Surface height of a travelling swell at a world point. Used by the buoyancy
 * solver so physics and pixels agree: the visual water shader displaces
 * `abs(sin + cos)` waves, and this mirrors that profile analytically.
 */
export function waveHeightAt(
  x: number,
  z: number,
  water: {
    waveHeight: number;
    waveLength: number;
    windForce: number;
    waveSpeed: number;
    /** Direction the wind blows, (x, z). Defaults to (1, 0.6). */
    windDirection?: [number, number];
  },
  timeSeconds: number,
): number {
  const wind = water.windDirection ?? [1, 0.6];
  const wl = Math.max(0.5, water.waveLength);
  const wh = Math.max(0, water.waveHeight);
  const dirX = wind[0] * 5;
  const dirZ = wind[1] * 5;
  const newY =
    Math.sin((x / wl) * Math.PI * 2 + timeSeconds * water.waveSpeed) * wh * dirX +
    Math.cos((z / wl) * Math.PI * 2 + timeSeconds * water.waveSpeed) * wh * dirZ;
  return Math.abs(newY);
}

/**
 * Archimedes buoyancy for one rigid body.
 *
 * Returns the upward fraction of gravity to apply, given how much of the body
 * volume is under the surface. A body whose density matches the fluid ends up
 * half-submerged, exactly like a real hull.
 */
export function buoyancyFactor(
  densityKgM3: number,
  fluidDensityKgM3: number,
  submergedFraction: number,
): number {
  if (fluidDensityKgM3 <= 0) return 0;
  return (fluidDensityKgM3 / Math.max(0.0001, densityKgM3)) * clamp01(submergedFraction);
}
