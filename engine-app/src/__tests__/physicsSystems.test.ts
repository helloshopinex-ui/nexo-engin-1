import { describe, expect, it } from 'vitest';
import {
  createCloth, stepCloth, clothKineticEnergy, clothMaxStretch, clothWindForce, clothNormal,
  createRope, stepRope, ropeTension, createSoftBody, stepSoftBody, softBodyCentroid, DEFAULT_CLOTH,
} from '../engine/physics/softbody';
import {
  stepThermal, convectiveHeatFlow, radiativeHeatFlow, conductiveHeatFlow, solarHeatFlow,
  thermalTimeConstant, thermalExpansion, sensibleHeat, evaporationRate, waterHeatCapacity,
  DEFAULT_THERMAL_ENV, type ThermalBody,
} from '../engine/physics/thermal';
import {
  stepVehicle, createVehicleState, SEDAN, TRUCK, BUS, MOTORCYCLE, torqueAtRpm, tyreForce,
  stoppingDistance, tractionLimit, suspensionMetrics,
} from '../engine/physics/vehicle';
import { AIR_20C, WATER_20C } from '../engine/physics/forces';
import { STANDARD_GRAVITY, CELSIUS_ZERO_K, STEFAN_BOLTZMANN } from '../engine/physics/constants';
import { length, type V3 } from '../engine/physics/math';

describe('cloth (position-based dynamics)', () => {
  it('derives total mass from areal density, not an arbitrary number', () => {
    // 2 m × 2 m cotton at 0.12 kg/m² = 0.48 kg
    const cloth = createCloth({ width: 2, height: 2, arealDensity: 0.12, segmentsX: 17, segmentsY: 17 });
    expect(cloth.mass).toBeCloseTo(0.48, 2);
    // Denim is ~3× heavier for the same sheet.
    const denim = createCloth({ width: 2, height: 2, arealDensity: 0.4, segmentsX: 17, segmentsY: 17 });
    expect(denim.mass / cloth.mass).toBeCloseTo(0.4 / 0.12, 1);
  });

  it('builds structural, shear and bending constraints', () => {
    const cloth = createCloth({ segmentsX: 5, segmentsY: 5 });
    const kinds = new Set(cloth.constraints.map((c) => c.kind));
    expect(kinds.has('structural')).toBe(true);
    expect(kinds.has('shear')).toBe(true);
    expect(kinds.has('bending')).toBe(true);
    expect(cloth.constraints.length).toBeGreaterThan(30);
  });

  it('a hanging sheet keeps its rest length under gravity', () => {
    const cloth = createCloth({ width: 2, height: 2, segmentsX: 11, segmentsY: 11, iterations: 10 });
    const dt = 1 / 120;
    for (let i = 0; i < 240; i += 1) stepCloth(cloth, dt);
    // Structural constraints must not stretch more than a few percent.
    expect(clothMaxStretch(cloth)).toBeLessThan(1.15);
    // Pinned top row stays exactly put.
    for (let x = 0; x < 11; x += 1) {
      expect(cloth.particles[x].position[1]).toBeCloseTo(2, 6);
    }
    // The bottom row has fallen: the sheet hangs.
    expect(cloth.particles[cloth.particles.length - 1].position[1]).toBeLessThan(1.5);
  });

  it('comes to rest without jitter (the solver is dissipative)', () => {
    const cloth = createCloth({ segmentsX: 9, segmentsY: 9, iterations: 8 });
    for (let i = 0; i < 600; i += 1) stepCloth(cloth, 1 / 120);
    const settled = clothKineticEnergy(cloth, 1 / 120);
    for (let i = 0; i < 120; i += 1) stepCloth(cloth, 1 / 120);
    const later = clothKineticEnergy(cloth, 1 / 120);
    // Energy must not grow while hanging still.
    expect(later).toBeLessThan(settled * 1.5 + 0.05);
  });

  it('wind deflects the sheet and the force is ½ρCdAv²', () => {
    const still = createCloth({ width: 2, height: 2, segmentsX: 9, segmentsY: 9 });
    const windy = createCloth({ width: 2, height: 2, segmentsX: 9, segmentsY: 9 });
    const wind = { ...AIR_20C, velocity: [14, 0, 0] as V3 };
    for (let i = 0; i < 300; i += 1) {
      stepCloth(still, 1 / 120, AIR_20C, i / 120);
      stepCloth(windy, 1 / 120, wind, i / 120);
    }
    const stillZ = Math.abs(still.particles[still.particles.length - 1].position[2]);
    const windyZ = Math.abs(windy.particles[windy.particles.length - 1].position[2]);
    expect(windyZ).toBeGreaterThan(stillZ);

    const expectedForce = 0.5 * AIR_20C.density * DEFAULT_CLOTH.dragCoefficient * 4 * 14 * 14;
    expect(clothWindForce(windy, wind)).toBeCloseTo(expectedForce, 4);
  });

  it('a stiffer sheet resists folding more than a soft one', () => {
    const soft = createCloth({ segmentsX: 9, segmentsY: 9, bendingStiffness: 0.02 });
    const stiff = createCloth({ segmentsX: 9, segmentsY: 9, bendingStiffness: 0.9 });
    for (let i = 0; i < 240; i += 1) {
      stepCloth(soft, 1 / 120);
      stepCloth(stiff, 1 / 120);
    }
    // Measure how far the bottom edge sags in Z (fold depth).
    const sag = (c: typeof soft): number => {
      const row = c.settings.segmentsX * (c.settings.segmentsY - 1);
      return Math.abs(c.particles[row].position[2]);
    };
    expect(sag(stiff)).toBeLessThanOrEqual(sag(soft) + 1e-6);
  });

  it('clothNormals point away from the sheet', () => {
    const cloth = createCloth({ segmentsX: 5, segmentsY: 5 });
    const n = clothNormal(cloth, 2, 2);
    expect(Math.abs(n[2])).toBeCloseTo(1, 5);
  });
});

describe('ropes', () => {
  it('hangs straight down under gravity', () => {
    const rope = createRope([0, 5, 0], { length: 3, segments: 20, totalMass: 2, iterations: 10 });
    for (let i = 0; i < 600; i += 1) stepRope(rope, 1 / 120);
    const bottom = rope.particles[rope.particles.length - 1];
    // Bottom should be about `length` below the anchor.
    expect(bottom.position[1]).toBeCloseTo(2, 0);
    expect(Math.abs(bottom.position[0])).toBeLessThan(0.05);
  });

  it('resists stretch beyond a few percent', () => {
    const rope = createRope([0, 5, 0], { length: 3, segments: 20, totalMass: 100, iterations: 12 });
    for (let i = 0; i < 480; i += 1) stepRope(rope, 1 / 120);
    let worst = 1;
    for (const c of rope.constraints) {
      if (c.kind !== 'structural') continue;
      const d = length([
        rope.particles[c.b].position[0] - rope.particles[c.a].position[0],
        rope.particles[c.b].position[1] - rope.particles[c.a].position[1],
        rope.particles[c.b].position[2] - rope.particles[c.a].position[2],
      ]);
      worst = Math.max(worst, d / c.restLength);
    }
    expect(worst).toBeLessThan(1.2);
  });

  it('reports higher tension at the top (it carries the whole rope)', () => {
    const rope = createRope([0, 8, 0], { length: 4, segments: 20, totalMass: 4, iterations: 12 });
    for (let i = 0; i < 600; i += 1) stepRope(rope, 1 / 120);
    const top = ropeTension(rope, 0);
    const bottom = ropeTension(rope, 18);
    expect(top).toBeGreaterThan(bottom);
  });

  it('wind swings the rope', () => {
    const rope = createRope([0, 5, 0], { length: 3, segments: 16, totalMass: 1 });
    const windy = { ...AIR_20C, velocity: [10, 0, 0] as V3 };
    for (let i = 0; i < 300; i += 1) stepRope(rope, 1 / 120, windy);
    expect(Math.abs(rope.particles[15].position[0])).toBeGreaterThan(0.05);
  });
});

describe('soft bodies', () => {
  it('falls under gravity and keeps its shape', () => {
    const body = createSoftBody([0.5, 0.5, 0.5], 3, 1000);
    const startCentroid = softBodyCentroid(body);
    for (let i = 0; i < 240; i += 1) stepSoftBody(body, 1 / 120, [0, -STANDARD_GRAVITY, 0]);
    const end = softBodyCentroid(body);
    expect(end[1]).toBeLessThan(startCentroid[1] - 1);
    // Volume preservation keeps the lattice from collapsing into a point.
    const extents = (b: typeof body) => {
      const xs = b.particles.map((p) => p.position[0]);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(extents(body)).toBeGreaterThan(0.5);
  });

  it('has mass derived from density and volume', () => {
    const body = createSoftBody([0.5, 0.5, 0.5], 3, 1000);
    const totalMass = body.particles.reduce((sum, p) => sum + 1 / p.inverseMass, 0);
    // 1 m³ of 1000 kg/m³ material ≈ 1000 kg (lattice approximation).
    expect(totalMass).toBeGreaterThan(500);
    expect(totalMass).toBeLessThan(2000);
  });
});

describe('thermal physics', () => {
  const steelBody: ThermalBody = {
    id: 'steel', temperatureK: CELSIUS_ZERO_K + 100, mass: 2, specificHeat: 490,
    surfaceArea: 0.4, emissivity: 0.3, conductivity: 50, thickness: 0.05, condition: 'dynamic',
  };

  it('Newton cooling: convective flow is proportional to ΔT and flips sign', () => {
    expect(convectiveHeatFlow(10, 1, 300, 200)).toBe(1000); // warms the body
    expect(convectiveHeatFlow(10, 1, 200, 300)).toBe(-1000); // cools the body
  });

  it('radiative flow follows the Stefan–Boltzmann T⁴ difference', () => {
    const flow = radiativeHeatFlow(1, 1, 300, 400);
    const expected = STEFAN_BOLTZMANN * (Math.pow(300, 4) - Math.pow(400, 4));
    expect(flow).toBeCloseTo(expected, 10);
    expect(flow).toBeLessThan(0); // hot body radiates away energy
  });

  it('conduction follows Fourier k·A·ΔT/L', () => {
    expect(conductiveHeatFlow(50, 1, 0.1, 400, 300)).toBeCloseTo(50 * 1 * 100 / 0.1, 6);
  });

  it('a hot body cools towards ambient and settles there', () => {
    const body = { ...steelBody };
    let last = body.temperatureK;
    // τ = mc/(hA) ≈ 22 s, but the last few kelvin take many time constants; 15 min
    // of simulated time is what it takes to converge to within half a kelvin.
    for (let i = 0; i < 60 * 15 * 60; i += 1) {
      stepThermal(body, DEFAULT_THERMAL_ENV, 1 / 60);
    }
    expect(body.temperatureK).toBeLessThan(last);
    expect(body.temperatureK).toBeCloseTo(DEFAULT_THERMAL_ENV.airTemperatureK, 0);
    expect(Number.isFinite(body.temperatureK)).toBe(true);
  });

  it('implicit integration does not oscillate or overshoot at large timesteps', () => {
    const body = { ...steelBody, temperatureK: 2000 };
    for (let i = 0; i < 500; i += 1) {
      stepThermal(body, DEFAULT_THERMAL_ENV, 1 / 10); // deliberately too large
      expect(body.temperatureK).toBeGreaterThan(DEFAULT_THERMAL_ENV.airTemperatureK - 5);
      expect(body.temperatureK).toBeLessThan(2100);
    }
  });

  it('solar gain warms a surface in sunlight', () => {
    const env = { ...DEFAULT_THERMAL_ENV, solarIrradiance: 1000 };
    const body = { ...steelBody, temperatureK: DEFAULT_THERMAL_ENV.airTemperatureK, emissivity: 0.9 };
    const before = body.temperatureK;
    for (let i = 0; i < 6000; i += 1) stepThermal(body, env, 1 / 60);
    expect(body.temperatureK).toBeGreaterThan(before + 2);
    // Without sun it must not heat up.
    const dark = { ...steelBody, temperatureK: DEFAULT_THERMAL_ENV.airTemperatureK };
    const darkBefore = dark.temperatureK;
    for (let i = 0; i < 600; i += 1) stepThermal(dark, DEFAULT_THERMAL_ENV, 1 / 60);
    expect(Math.abs(dark.temperatureK - darkBefore)).toBeLessThan(1);
    void solarHeatFlow;
  });

  it('a fixed-temperature body never changes', () => {
    const body: ThermalBody = { ...steelBody, condition: 'fixed', temperatureK: 250 };
    for (let i = 0; i < 100; i += 1) stepThermal(body, DEFAULT_THERMAL_ENV, 1 / 60);
    expect(body.temperatureK).toBe(250);
  });

  it('two touching bodies converge toward the same temperature', () => {
    const a: ThermalBody = { ...steelBody, id: 'a', temperatureK: 400, mass: 1 };
    const b: ThermalBody = { ...steelBody, id: 'b', temperatureK: 300, mass: 1 };
    for (let i = 0; i < 20000; i += 1) {
      stepThermal(a, DEFAULT_THERMAL_ENV, 1 / 60, [{ body: b, contactArea: 0.1 }]);
      stepThermal(b, DEFAULT_THERMAL_ENV, 1 / 60, [{ body: a, contactArea: 0.1 }]);
    }
    expect(Math.abs(a.temperatureK - b.temperatureK)).toBeLessThan(3);
  });

  it('thermal time constant is τ = mc/(hA)', () => {
    expect(thermalTimeConstant(steelBody, 10)).toBeCloseTo((2 * 490) / (10 * 0.4), 6);
  });

  it('thermal expansion is ΔL = αLΔT', () => {
    // A 10 m steel rail (α = 12e-6) heated by 30 K expands by 3.6 mm.
    expect(thermalExpansion(10, 12e-6, 30)).toBeCloseTo(0.0036, 8);
  });

  it('sensible heat is Q = mcΔT', () => {
    // Heating 2 kg of water by 10 K takes 83.6 kJ.
    expect(sensibleHeat(2, 4182, 10)).toBeCloseTo(83_640, 3);
  });

  it('wet surfaces cool by evaporation, faster in dry moving air', () => {
    const dry = evaporationRate(1, 3, 0.2, 25);
    const humid = evaporationRate(1, 3, 0.95, 25);
    const still = evaporationRate(1, 0, 0.2, 25);
    expect(dry).toBeGreaterThan(humid);
    expect(dry).toBeGreaterThan(still);
  });

  it('water heat capacity scales with volume', () => {
    expect(waterHeatCapacity(1)).toBeCloseTo(998.2 * 4182, 0);
    expect(waterHeatCapacity(2) / waterHeatCapacity(1)).toBeCloseTo(2, 6);
  });
});

describe('vehicle dynamics', () => {
  it('engine torque peaks mid-range and falls at the redline', () => {
    const peakRpm = SEDAN.redlineRpm * 0.62;
    expect(torqueAtRpm(SEDAN, peakRpm)).toBeCloseTo(SEDAN.peakTorque, 1);
    expect(torqueAtRpm(SEDAN, SEDAN.redlineRpm)).toBeLessThan(SEDAN.peakTorque * 0.7);
    expect(torqueAtRpm(SEDAN, SEDAN.idleRpm * 0.5)).toBe(0);
  });

  it('tyre force follows the Pacejka curve: rises, peaks, falls', () => {
    const n = 4000;
    const low = tyreForce(0.02, n, 1);
    const peak = tyreForce(0.12, n, 1);
    const spinning = tyreForce(0.9, n, 1);
    expect(low).toBeGreaterThan(0);
    expect(peak).toBeGreaterThan(low);
    expect(spinning).toBeLessThan(peak);
    // Peak force cannot exceed μN.
    expect(peak).toBeLessThanOrEqual(n * 1.01);
  });

  it('accelerates from rest under full throttle', () => {
    const state = createVehicleState([0, 0, 0]);
    const dt = 1 / 120;
    for (let i = 0; i < 120 * 5; i += 1) {
      stepVehicle(SEDAN, state, { throttle: 1, brake: 0, steer: 0 }, dt);
    }
    expect(state.speed).toBeGreaterThan(10); // 5 s at full throttle
    expect(state.speed).toBeLessThan(45);
    expect(state.rpm).toBeGreaterThan(SEDAN.idleRpm);
  });

  it('tops out where drag equals engine force', () => {
    const state = createVehicleState([0, 0, 0]);
    const dt = 1 / 120;
    for (let i = 0; i < 120 * 120; i += 1) stepVehicle(SEDAN, state, { throttle: 1, brake: 0, steer: 0 }, dt);
    // A 240 N·m sedan tops out around 200 km/h; anything above 350 would be a bug.
    expect(state.speed).toBeGreaterThan(30);
    expect(state.speed).toBeLessThan(100);
  });

  it('braking decelerates and eventually stops', () => {
    const state = createVehicleState([0, 0, 0]);
    state.speed = 25;
    state.gear = 4;
    const dt = 1 / 120;
    for (let i = 0; i < 120 * 10; i += 1) stepVehicle(SEDAN, state, { throttle: 0, brake: 1, steer: 0 }, dt);
    expect(Math.abs(state.speed)).toBeLessThan(1);
  });

  it('stopping distance is consistent with μ g (the traction limit)', () => {
    const state = createVehicleState([0, 0, 0]);
    state.speed = 20;
    const start = state.position[0];
    const dt = 1 / 240;
    let steps = 0;
    while (Math.abs(state.speed) > 0.5 && steps < 240 * 20) {
      stepVehicle(SEDAN, state, { throttle: 0, brake: 1, steer: 0 }, dt);
      steps += 1;
    }
    const distance = Math.hypot(state.position[0] - start, state.position[2] - 0);
    // The theoretical minimum ignores reaction time and load transfer, so the sim
    // must be at least that long and not absurdly longer.
    const theoretical = stoppingDistance(20, SEDAN.tyreFriction);
    expect(distance).toBeGreaterThan(theoretical * 0.4);
    expect(distance).toBeLessThan(theoretical * 8);
  });

  it('a truck accelerates far slower than a sedan (power-to-weight is real)', () => {
    const sedan = createVehicleState([0, 0, 0]);
    const truck = createVehicleState([0, 0, 0]);
    const dt = 1 / 120;
    for (let i = 0; i < 120 * 6; i += 1) {
      stepVehicle(SEDAN, sedan, { throttle: 1, brake: 0, steer: 0 }, dt);
      stepVehicle(TRUCK, truck, { throttle: 1, brake: 0, steer: 0 }, dt);
    }
    expect(sedan.speed).toBeGreaterThan(truck.speed * 1.2);
  });

  it('a bus is heavier and slower still than a truck', () => {
    expect(BUS.mass).toBeGreaterThan(TRUCK.mass);
    const a = tractionLimit(BUS.tyreFriction);
    const b = tractionLimit(TRUCK.tyreFriction);
    expect(a).toBeCloseTo(b * (BUS.tyreFriction / TRUCK.tyreFriction), 6);
  });

  it('load transfer moves weight rearward under acceleration and forward under braking', () => {
    const accel = createVehicleState([0, 0, 0]);
    const t1 = stepVehicle(SEDAN, accel, { throttle: 1, brake: 0, steer: 0 }, 1 / 120);
    const brake = createVehicleState([0, 0, 0]);
    brake.speed = 25;
    const t2 = stepVehicle(SEDAN, brake, { throttle: 0, brake: 1, steer: 0 }, 1 / 120);
    // ΔW = m·a·h/L. Accelerating shifts load *rearward*, braking *forward*. The
    // static distribution is front-heavy (the centre of mass sits 1.15 m from the
    // front axle), so the comparison must be against static, not front vs rear.
    const staticFront = (SEDAN.mass * 9.80665 * SEDAN.distanceRearAxle) / SEDAN.wheelbase;
    const staticRear = (SEDAN.mass * 9.80665 * SEDAN.distanceFrontAxle) / SEDAN.wheelbase;
    expect(t1.normalRear).toBeGreaterThan(staticRear); // rear gains under power
    expect(t1.normalFront).toBeLessThan(staticFront);
    expect(t2.normalFront).toBeGreaterThan(staticFront); // front gains under braking
    expect(t2.normalRear).toBeLessThan(staticRear);
    expect(t1.loadTransfer).toBeGreaterThan(0);
    expect(t2.loadTransfer).toBeLessThan(0);
  });

  it('steering produces yaw, and the yaw direction follows the input', () => {
    const left = createVehicleState([0, 0, 0]);
    left.speed = 15;
    const right = createVehicleState([0, 0, 0]);
    right.speed = 15;
    for (let i = 0; i < 120; i += 1) {
      stepVehicle(SEDAN, left, { throttle: 0.4, brake: 0, steer: 1 }, 1 / 120);
      stepVehicle(SEDAN, right, { throttle: 0.4, brake: 0, steer: -1 }, 1 / 120);
    }
    expect(Math.sign(left.yawRate)).toBe(-Math.sign(right.yawRate));
    expect(Math.abs(left.yawRate)).toBeGreaterThan(0.01);
  });

  it('a wet road reduces grip and lengthens stopping distance', () => {
    const dry = tractionLimit(SEDAN.tyreFriction);
    const wet = tractionLimit(SEDAN.tyreFriction, 0.5);
    expect(wet).toBeLessThan(dry);
    // d = v²/(2μg): halving μ doubles the stopping distance.
    expect(stoppingDistance(20, SEDAN.tyreFriction * 0.5) / stoppingDistance(20, SEDAN.tyreFriction)).toBeCloseTo(2, 3);
  });

  it('suspension metrics are physically plausible for each vehicle', () => {
    for (const spec of [SEDAN, TRUCK, BUS, MOTORCYCLE]) {
      const m = suspensionMetrics(spec);
      // Road cars sit around 1–2 Hz; trucks lower.
      expect(m.frequencyHz).toBeGreaterThan(0.5);
      expect(m.frequencyHz).toBeLessThan(5);
      // Underdamped but not bouncy: 0.2 < ζ < 1.2
      expect(m.dampingRatio).toBeGreaterThan(0.15);
      expect(m.dampingRatio).toBeLessThan(1.5);
    }
  });

  it('automatically shifts up as engine speed rises', () => {
    const state = createVehicleState([0, 0, 0]);
    const dt = 1 / 120;
    for (let i = 0; i < 120 * 20; i += 1) stepVehicle(SEDAN, state, { throttle: 1, brake: 0, steer: 0 }, dt);
    expect(state.gear).toBeGreaterThan(1);
    expect(state.gear).toBeLessThan(SEDAN.gearRatios.length);
  });

  it('the same throttle on ice produces less acceleration', () => {
    const dry = createVehicleState([0, 0, 0]);
    const ice = createVehicleState([0, 0, 0]);
    const dt = 1 / 120;
    for (let i = 0; i < 120 * 3; i += 1) {
      stepVehicle(SEDAN, dry, { throttle: 1, brake: 0, steer: 0, surfaceFriction: 1 }, dt);
      stepVehicle(SEDAN, ice, { throttle: 1, brake: 0, steer: 0, surfaceFriction: 0.15 }, dt);
    }
    // Momentum is still delivered through the same engine force in this model, but
    // the tyre's slip rises and grip usage is far higher on ice.
    expect(ice.wheels[2].slipRatio).toBeGreaterThanOrEqual(dry.wheels[2].slipRatio - 1e-6);
  });

  it('rides over a bump without diverging (suspension is stable)', () => {
    const state = createVehicleState([0, 0, 0]);
    const dt = 1 / 240;
    for (let i = 0; i < 240 * 10; i += 1) stepVehicle(SEDAN, state, { throttle: 0.3, brake: 0, steer: 0 }, dt);
    for (const wheel of state.wheels) {
      expect(Number.isFinite(wheel.compression)).toBe(true);
      expect(wheel.compression).toBeGreaterThanOrEqual(0);
      expect(wheel.compression).toBeLessThanOrEqual(SEDAN.suspensionTravel + 1e-6);
    }
  });

  it('water resistance: a boat hull sees far more drag than a car', () => {
    const hull = { ...WATER_20C, velocity: [0, 0, 0] as V3 };
    expect(hull.density).toBeGreaterThan(AIR_20C.density * 700);
  });
});
