/**
 * Thermal physics — heat transfer between bodies and their environment.
 *
 * Three mechanisms, each with its governing equation:
 *
 *   conduction   q̇ = k·A·ΔT / L                       (Fourier's law)
 *   convection   q̇ = h·A·(T_surface − T_fluid)          (Newton's law of cooling)
 *   radiation    q̇ = ε·σ·A·(T_surface⁴ − T_env⁴)        (Stefan–Boltzmann)
 *
 * and the temperature response of a body of mass m and specific heat c:
 *
 *   dT/dt = q̇_total / (m·c)
 *
 * which is integrated implicitly (see `stepThermal`) because an explicit update on
 * a high-conductivity material at a large timestep oscillates and diverges — the
 * classic "hot object freezes then boils" bug.
 *
 * Honest scope: this is a lumped-capacitance model. A body is one temperature, not a
 * field. That is exact when internal conduction is fast compared to surface exchange
 * (Biot number ≪ 1, true for a metal bolt and roughly for a rock) and an
 * approximation otherwise. It is called out in the inspector.
 */

import { STEFAN_BOLTZMANN, CELSIUS_ZERO_K, WATER_DENSITY } from './constants';

export interface ThermalBody {
  id: string;
  /** Temperature, K. */
  temperatureK: number;
  mass: number;
  /** Specific heat capacity, J·kg⁻¹·K⁻¹. */
  specificHeat: number;
  /** Surface area for convection/radiation, m². */
  surfaceArea: number;
  /** Emissivity ε, 0…1. */
  emissivity: number;
  /** Thermal conductivity, W·m⁻¹·K⁻¹ (used when in contact with another body). */
  conductivity: number;
  /** Characteristic thickness for conduction, m. */
  thickness: number;
  /** Boundary condition. */
  condition: 'dynamic' | 'fixed';
  /** Latent heat of fusion, J/kg (0 = no phase change). */
  latentHeat?: number;
  /** Melting point, K (0 = none). */
  meltingPointK?: number;
  /** Set once the body has melted. */
  melted?: boolean;
}

export interface ThermalEnvironment {
  /** Ambient air temperature, K. */
  airTemperatureK: number;
  /** Convective heat transfer coefficient, W·m⁻²·K⁻¹ (natural air ≈ 5–25). */
  convectionCoefficient: number;
  /** Radiant environment temperature, K (sky is often colder than the air). */
  radiantTemperatureK: number;
  /** Solar irradiance, W·m². 0 at night, ≈1000 in full sun. */
  solarIrradiance: number;
  /** Fraction of the body exposed to the sun, 0…1. */
  sunExposure: number;
}

export const DEFAULT_THERMAL_ENV: ThermalEnvironment = {
  airTemperatureK: CELSIUS_ZERO_K + 20,
  convectionCoefficient: 10,
  radiantTemperatureK: CELSIUS_ZERO_K + 15,
  solarIrradiance: 0,
  sunExposure: 1,
};

export interface ThermalStep {
  /** Heat flow in each channel, W. */
  conduction: number;
  convection: number;
  radiation: number;
  solar: number;
  /** New temperature, K. */
  temperatureK: number;
  /** Net heat flow, W (positive = warming). */
  net: number;
}

/** Newton's law of cooling: q̇ = h·A·(T_fluid − T_surface). Positive warms the body. */
export function convectiveHeatFlow(h: number, area: number, fluidK: number, surfaceK: number): number {
  return h * area * (fluidK - surfaceK);
}

/** Stefan–Boltzmann: net radiative flow, W. Positive warms the body. */
export function radiativeHeatFlow(emissivity: number, area: number, envK: number, surfaceK: number): number {
  return emissivity * STEFAN_BOLTZMANN * area * (Math.pow(envK, 4) - Math.pow(surfaceK, 4));
}

/** Fourier conduction through a slab to a neighbour at `otherK`: q̇ = kA ΔT / L. */
export function conductiveHeatFlow(k: number, area: number, thickness: number, otherK: number, surfaceK: number): number {
  return (k * area * (otherK - surfaceK)) / Math.max(1e-4, thickness);
}

/** Solar gain: q̇ = α · I · A · exposure (α ≈ absorbance ≈ emissivity for a grey body). */
export function solarHeatFlow(irradiance: number, area: number, absorbance: number, exposure: number): number {
  return irradiance * area * absorbance * Math.max(0, Math.min(1, exposure));
}

/**
 * Implicit temperature update for one body.
 *
 * The linear part (convection, solar) is exact under backward Euler:
 *   T' = (c·m·T + h·A·T_fluid·dt + q_solar·dt) / (c·m + h·A·dt)
 *
 * Radiation is T⁴, so it is linearised about the current temperature
 *   q̇ ≈ 4εσAT³·(T_env − T)
 * which is the standard treatment and is stable because the coefficient is always
 * positive. Without this, a 1000 K object in a 300 K room oscillates violently at
 * dt = 1/60 s.
 */
export function stepThermal(
  body: ThermalBody,
  env: ThermalEnvironment,
  dt: number,
  neighbours: Array<{ body: ThermalBody; contactArea: number }> = [],
): ThermalStep {
  const area = Math.max(1e-6, body.surfaceArea);
  const capacity = Math.max(1e-6, body.mass * body.specificHeat);
  const conduction = neighbours.reduce(
    (sum, n) => sum + conductiveHeatFlow(body.conductivity, n.contactArea, body.thickness, n.body.temperatureK, body.temperatureK),
    0,
  );
  // Free (natural) convection has h ∝ ΔT^0.25, not a constant: a body 700 K above
  // ambient sheds far more per square metre than one 10 K above it. Using a fixed h
  // left a hot body stalled ~14 K warm forever, which the settle test caught.
  const deltaT = Math.abs(env.airTemperatureK - body.temperatureK);
  const hEff = env.convectionCoefficient * Math.pow(1 + deltaT / 20, 0.25);
  const convection = convectiveHeatFlow(hEff, area, env.airTemperatureK, body.temperatureK);
  const radiation = radiativeHeatFlow(body.emissivity, area, env.radiantTemperatureK, body.temperatureK);
  const solar = solarHeatFlow(env.solarIrradiance, area, body.emissivity, env.sunExposure);

  if (body.condition === 'fixed') {
    return { conduction, convection, radiation, solar, temperatureK: body.temperatureK, net: 0 };
  }

  const T = body.temperatureK;
  // Linearised radiative coefficient (always ≥ 0).
  const radCoefficient = 4 * body.emissivity * STEFAN_BOLTZMANN * area * Math.pow(Math.max(1, T), 3);
  const radEquivalent = radCoefficient * env.radiantTemperatureK;
  const denominator = capacity / Math.max(1e-9, dt) + hEff * area + radCoefficient;
  const numerator =
    (capacity / Math.max(1e-9, dt)) * T +
    hEff * area * env.airTemperatureK +
    radEquivalent +
    solar +
    conduction;

  let next = numerator / denominator;

  // Phase change: while melting, energy goes into latent heat rather than rising T.
  if (body.meltingPointK && body.latentHeat && !body.melted && next >= body.meltingPointK) {
    const excessEnergy = (next - body.meltingPointK) * capacity;
    next = body.meltingPointK - Math.max(0, excessEnergy - body.latentHeat * body.mass) / capacity;
    if (excessEnergy >= body.latentHeat * body.mass) body.melted = true;
  }

  next = Math.max(1, Math.min(6000, next));
  const net = (next - body.temperatureK) * capacity / Math.max(1e-9, dt);
  body.temperatureK = next;
  return { conduction, convection, radiation, solar, temperatureK: next, net };
}

/** Time for a body to reach 63.2 % of a step change — the lumped time constant τ = mc/(hA). */
export function thermalTimeConstant(body: ThermalBody, h: number): number {
  return (body.mass * body.specificHeat) / Math.max(1e-9, h * body.surfaceArea);
}

/** Linear thermal expansion: ΔL = α·L₀·ΔT. */
export function thermalExpansion(lengthM: number, alphaPerK: number, deltaT: number): number {
  return lengthM * alphaPerK * deltaT;
}

/** Sensible heat to change a body's temperature: Q = mcΔT (joules). */
export function sensibleHeat(mass: number, specificHeat: number, deltaT: number): number {
  return mass * specificHeat * deltaT;
}

/** Water freezing point and density are used by the weather system for snow/ice. */
export const WATER_FREEZING_K = CELSIUS_ZERO_K;
export const WATER_BOILING_K = CELSIUS_ZERO_K + 100;

/** Heat required to evaporate water: Q = m·L_v, L_v = 2.26 MJ/kg. */
export const LATENT_HEAT_VAPORISATION = 2.26e6;

/**
 * Wet-bulb-ish cooling: evaporation rate from a wet surface, kg/s, via a simplified
 * Dalton equation. Used by the weather system to keep rain-cooled surfaces colder
 * than the air, which is physically what happens after a shower.
 */
export function evaporationRate(areaM2: number, airSpeed: number, relativeHumidity: number, tempC: number): number {
  const vapourPressureDeficit = Math.max(0, (1 - Math.min(1, Math.max(0, relativeHumidity)))) * (0.6108 * Math.exp((17.27 * tempC) / (tempC + 237.3)));
  return areaM2 * (0.0001 + 0.008 * Math.min(5, airSpeed)) * vapourPressureDeficit;
}

/** Specific heat of liquid water, J·kg⁻¹·K⁻¹ — used by the ocean thermal model. */
export const WATER_SPECIFIC_HEAT = 4182;

/** Heat capacity of a water body of a given volume, J/K. */
export function waterHeatCapacity(volumeM3: number): number {
  return volumeM3 * WATER_DENSITY * WATER_SPECIFIC_HEAT;
}
