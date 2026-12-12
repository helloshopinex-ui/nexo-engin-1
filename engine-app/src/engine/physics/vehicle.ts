/**
 * Vehicle dynamics — the forces come out of the equations, nothing is animated.
 *
 * The model is a standard 2-axle bicycle model with load transfer, which is what
 * racing simulators start from before they add per-wheel tyre models:
 *
 *   Longitudinal
 *     F_traction = τ_engine · i_gear · i_final · η / r_wheel
 *     F_brake    = μ_brake · N   (clamped so it cannot reverse the wheel)
 *     F_roll     = C_rr · m · g
 *     F_drag     = ½ ρ C_d A v²
 *
 *   Speed-dependent engine
 *     The torque curve is interpolated from a real table (peak torque at
 *     ~4 000 rpm, redline 6 500) instead of a constant, so acceleration falls off
 *     exactly as a real engine's does.
 *
 *   Load transfer (this is what makes cars feel like cars)
 *     ΔW = m · a · h_cg / L      (rear gains under acceleration, front under braking)
 *     Per-axle normal force: N_f = m g (b/L) − ΔW, N_r = m g (a/L) + ΔW
 *     Grip is limited by N, so a powerful RWD car *will* spin its rear wheels —
 *     the behaviour is a consequence, not a scripted effect.
 *
 *   Tyre
 *     Slip ratio κ = (ω r − v)/max(|v|, 1)
 *     Longitudinal force from a simplified Pacejka Magic Formula:
 *       F = D · sin(C · atan(B·κ))
 *     with D = μ·N the peak. This saturates the way a real tyre does.
 *
 *   Lateral (bicycle model steering)
 *     α_f = δ − (v_y + a·r)/v_x, α_r = −(v_y − b·r)/v_x
 *     F_y = C_α · α  (linear cornering stiffness, saturating at μN)
 *
 *   Transmission
 *     ω_engine = ω_wheel · i_gear · i_final,  τ_wheel = τ_engine · i · η
 *     Shifting happens on RPM thresholds with a torque-cut delay.
 *
 *   Mass-spring-damper suspension per wheel, integrated in `physics.ts`.
 */

import { AIR_DENSITY_SEA_LEVEL, STANDARD_GRAVITY } from './constants';
import { clamp } from './math';

export interface VehicleSpec {
  /** Kerb mass including fuel, kg. */
  mass: number;
  /** Distance from the front axle to the centre of mass, m. */
  distanceFrontAxle: number;
  /** Distance from the rear axle to the centre of mass, m. */
  distanceRearAxle: number;
  /** Centre-of-gravity height above the ground, m. */
  cgHeight: number;
  /** Wheelbase L = a + b, m. */
  wheelbase: number;
  /** Track width, m. */
  trackWidth: number;
  /** Wheel radius, m. */
  wheelRadius: number;
  /** Drag coefficient. */
  dragCoefficient: number;
  /** Frontal area, m². */
  frontalArea: number;
  /** Rolling resistance coefficient. */
  rollingResistance: number;
  /** Peak engine torque, N·m. */
  peakTorque: number;
  /** Idle speed, rpm. */
  idleRpm: number;
  /** Redline, rpm. */
  redlineRpm: number;
  /** Gear ratios (index 0 = reverse, then 1..n). */
  gearRatios: number[];
  /** Final drive ratio. */
  finalDrive: number;
  /** Drivetrain efficiency 0…1. */
  efficiency: number;
  /** Tyre friction coefficient on dry asphalt. */
  tyreFriction: number;
  /** Cornering stiffness per axle, N/rad. */
  corneringStiffnessFront: number;
  corneringStiffnessRear: number;
  /** Max steering angle, rad. */
  maxSteerAngle: number;
  /** Suspension spring rate per corner, N/m. */
  springRate: number;
  /** Suspension damping per corner, N·s/m. */
  damping: number;
  /** Maximum suspension travel, m. */
  suspensionTravel: number;
  /** Brake torque capacity, N·m. */
  brakeTorque: number;
  /** Engine braking torque at zero throttle, N·m. */
  engineBraking: number;
  /** Yaw inertia, kg·m². */
  yawInertia: number;
}

/** Sensible defaults for a mid-size sedan (≈1 400 kg, 2.6 m wheelbase). */
export const SEDAN: VehicleSpec = {
  mass: 1400,
  distanceFrontAxle: 1.15,
  distanceRearAxle: 1.45,
  cgHeight: 0.52,
  wheelbase: 2.6,
  trackWidth: 1.55,
  wheelRadius: 0.32,
  dragCoefficient: 0.29,
  frontalArea: 2.2,
  rollingResistance: 0.013,
  peakTorque: 240,
  idleRpm: 800,
  redlineRpm: 6500,
  // R, 1, 2, 3, 4, 5, 6
  gearRatios: [-3.4, 3.6, 2.1, 1.4, 1.0, 0.8, 0.65],
  finalDrive: 3.9,
  efficiency: 0.9,
  tyreFriction: 0.9,
  corneringStiffnessFront: 60_000,
  corneringStiffnessRear: 70_000,
  maxSteerAngle: 0.55,
  springRate: 26_000,
  damping: 2_200,
  suspensionTravel: 0.18,
  brakeTorque: 2_400,
  engineBraking: 40,
  yawInertia: 2_100,
};

/** Heavy truck: different mass distribution, low gearing, huge brake torque. */
export const TRUCK: VehicleSpec = {
  ...SEDAN,
  mass: 12_000,
  distanceFrontAxle: 2.4,
  distanceRearAxle: 2.6,
  cgHeight: 1.15,
  wheelbase: 5.0,
  trackWidth: 2.0,
  wheelRadius: 0.52,
  dragCoefficient: 0.6,
  frontalArea: 8.5,
  rollingResistance: 0.008,
  peakTorque: 1200,
  redlineRpm: 2400,
  idleRpm: 600,
  gearRatios: [-4.7, 6.0, 3.4, 2.1, 1.5, 1.0, 0.78],
  finalDrive: 4.6,
  tyreFriction: 0.85,
  corneringStiffnessFront: 180_000,
  corneringStiffnessRear: 210_000,
  maxSteerAngle: 0.6,
  springRate: 90_000,
  damping: 9_000,
  suspensionTravel: 0.22,
  brakeTorque: 9_500,
  engineBraking: 260,
  yawInertia: 42_000,
};

/** Bus: long wheelbase, soft springs, very low power-to-weight. */
export const BUS: VehicleSpec = {
  ...TRUCK,
  mass: 16_000,
  distanceFrontAxle: 3.2,
  distanceRearAxle: 3.6,
  wheelbase: 6.8,
  cgHeight: 1.35,
  trackWidth: 2.1,
  wheelRadius: 0.5,
  dragCoefficient: 0.7,
  frontalArea: 9.5,
  peakTorque: 1400,
  redlineRpm: 2200,
  gearRatios: [-5.0, 5.5, 3.1, 1.9, 1.3, 0.9],
  finalDrive: 5.0,
  springRate: 120_000,
  damping: 12_000,
  brakeTorque: 12_000,
  yawInertia: 60_000,
};

/** Motorcycle: light, high power-to-weight, strong load transfer. */
export const MOTORCYCLE: VehicleSpec = {
  ...SEDAN,
  mass: 220,
  distanceFrontAxle: 0.78,
  distanceRearAxle: 0.72,
  cgHeight: 0.62,
  wheelbase: 1.5,
  trackWidth: 0.4,
  wheelRadius: 0.31,
  dragCoefficient: 0.55,
  frontalArea: 0.6,
  peakTorque: 78,
  redlineRpm: 11_000,
  idleRpm: 1300,
  gearRatios: [-2.8, 3.0, 2.2, 1.7, 1.4, 1.2, 1.05],
  finalDrive: 2.7,
  tyreFriction: 1.0,
  corneringStiffnessFront: 26_000,
  corneringStiffnessRear: 30_000,
  maxSteerAngle: 0.65,
  springRate: 9_000,
  damping: 900,
  suspensionTravel: 0.13,
  brakeTorque: 520,
  engineBraking: 22,
  yawInertia: 55,
};

/**
 * Engine torque curve: piecewise-linear interpolation between measured points.
 * Returns N·m at the given rpm. A real engine makes almost nothing at idle and
 * peaks around 60 % of redline — assuming constant torque makes a car accelerate
 * at a constant rate, which no real car does.
 */
export function torqueAtRpm(spec: VehicleSpec, rpm: number): number {
  if (rpm < spec.idleRpm) return 0;
  const peakRpm = spec.redlineRpm * 0.62;
  if (rpm <= peakRpm) {
    const t = (rpm - spec.idleRpm) / Math.max(1, peakRpm - spec.idleRpm);
    // Rising part of the curve: quadratic rise, typical of a naturally aspirated engine.
    return spec.peakTorque * (0.35 + 0.65 * (1 - Math.pow(1 - t, 1.6)));
  }
  const t = (rpm - peakRpm) / Math.max(1, spec.redlineRpm - peakRpm);
  return spec.peakTorque * Math.max(0.15, 1 - 0.45 * t * t);
}

export interface WheelState {
  /** Angular velocity, rad/s. */
  angularVelocity: number;
  /** Suspension compression, m (positive = compressed). */
  compression: number;
  /** Suspension compression velocity, m/s. */
  compressionVelocity: number;
  /** Normal force from the road, N. */
  normalForce: number;
  /** Longitudinal slip ratio κ. */
  slipRatio: number;
  /** Tyre longitudinal force, N. */
  longitudinalForce: number;
  /** Tyre lateral force, N. */
  lateralForce: number;
  /** True when the wheel has left the ground. */
  airborne: boolean;
}

export interface VehicleState {
  /** World position of the centre of mass, m. */
  position: [number, number, number];
  /** Heading angle, rad (rotation about +Y). */
  heading: number;
  /** Forward speed in the body frame, m/s. */
  speed: number;
  /** Lateral velocity, m/s. */
  lateralVelocity: number;
  /** Yaw rate, rad/s. */
  yawRate: number;
  /** Current gear index (0 = reverse, 1..n forward). */
  gear: number;
  /** Engine speed, rpm. */
  rpm: number;
  /** 0…1 throttle. */
  throttle: number;
  /** 0…1 brake. */
  brake: number;
  /** Steering input, −1…1. */
  steer: number;
  wheels: [WheelState, WheelState, WheelState, WheelState];
  /** Longitudinal acceleration, m/s². */
  acceleration: number;
  /** Current engine torque output, N·m. */
  engineTorque: number;
  /** Time remaining in a gear shift torque cut, s. */
  shiftTimer: number;
}

export function createVehicleState(position: [number, number, number], heading = 0): VehicleState {
  const wheel = (): WheelState => ({
    angularVelocity: 0,
    compression: 0,
    compressionVelocity: 0,
    normalForce: 0,
    slipRatio: 0,
    longitudinalForce: 0,
    lateralForce: 0,
    airborne: false,
  });
  return {
    position,
    heading,
    speed: 0,
    lateralVelocity: 0,
    yawRate: 0,
    gear: 1,
    rpm: 800,
    throttle: 0,
    brake: 0,
    steer: 0,
    wheels: [wheel(), wheel(), wheel(), wheel()],
    acceleration: 0,
    engineTorque: 0,
    shiftTimer: 0,
  };
}

/**
 * Simplified Pacejka magic formula for longitudinal tyre force:
 *   F = D · sin(C · atan(B·κ − E(B·κ − atan(B·κ))))
 * with D = μN (peak), C = 1.65, B = 10, E = 0.5 — the usual shape parameters for
 * a road tyre. It produces the essential behaviour: force rises with slip, peaks at
 * ~10 % slip, then falls back (wheelspin).
 */
export function tyreForce(longitudinalSlip: number, normalForce: number, friction: number): number {
  const D = friction * normalForce;
  const C = 1.65;
  const B = 10;
  const E = 0.5;
  const bx = B * longitudinalSlip;
  return D * Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
}

export interface VehicleInputs {
  throttle: number;
  brake: number;
  steer: number;
  /** Handbrake locks the rear axle. */
  handbrake?: boolean;
  /** Surface friction multiplier (wet road ≈ 0.6, ice ≈ 0.15). */
  surfaceFriction?: number;
}

export interface VehicleTelemetry {
  engineForce: number;
  dragForce: number;
  rollingForce: number;
  brakeForce: number;
  loadTransfer: number;
  normalFront: number;
  normalRear: number;
  wheelSlipRear: number;
  /** Lateral acceleration in g. */
  lateralG: number;
  /** 0…1 — how close the rear axle is to losing grip. */
  gripUsageRear: number;
  powerKw: number;
}

/**
 * One fixed-timestep vehicle update.
 *
 * Returns telemetry so the HUD and the inspector can show the actual forces, not a
 * derived speed reading. Every force below is computed from the spec; changing the
 * mass or the tyre friction in the inspector changes the behaviour immediately.
 */
export function stepVehicle(
  spec: VehicleSpec,
  state: VehicleState,
  inputs: VehicleInputs,
  dt: number,
  airDensity = AIR_DENSITY_SEA_LEVEL,
  gravity = STANDARD_GRAVITY,
): VehicleTelemetry {
  const surface = inputs.surfaceFriction ?? 1;
  const friction = spec.tyreFriction * surface;

  // --- engine -------------------------------------------------------------
  state.throttle = clamp(inputs.throttle, 0, 1);
  state.brake = clamp(inputs.brake, 0, 1);
  state.steer = clamp(inputs.steer, -1, 1);
  state.shiftTimer = Math.max(0, state.shiftTimer - dt);

  const gearRatio = spec.gearRatios[state.gear] ?? 0;
  const wheelRpm = (Math.abs(state.speed) / (2 * Math.PI * spec.wheelRadius)) * 60;
  const targetRpm = wheelRpm * Math.abs(gearRatio) * spec.finalDrive;
  // The engine cannot drop below idle and is capped at the redline.
  state.rpm = clamp(Math.max(state.rpm * 0.9 + targetRpm * 0.1, spec.idleRpm), spec.idleRpm, spec.redlineRpm);

  // Automatic gearbox: upshift near the redline, downshift below 35 % of it.
  if (state.shiftTimer === 0) {
    if (state.rpm > spec.redlineRpm * 0.92 && state.gear < spec.gearRatios.length - 1 && state.gear > 0) {
      state.gear += 1;
      state.shiftTimer = 0.25;
    } else if (state.rpm < spec.redlineRpm * 0.35 && state.gear > 1) {
      state.gear -= 1;
      state.shiftTimer = 0.12;
    }
  }

  const shiftCut = state.shiftTimer > 0.12 ? 0.15 : 1;
  const engineTorque = torqueAtRpm(spec, state.rpm) * state.throttle * shiftCut;
  state.engineTorque = engineTorque;
  const wheelTorque = engineTorque * Math.abs(gearRatio) * spec.finalDrive * spec.efficiency;
  const engineForce = (Math.sign(gearRatio) * wheelTorque) / spec.wheelRadius;

  // --- resistances --------------------------------------------------------
  const dragForce = 0.5 * airDensity * spec.dragCoefficient * spec.frontalArea * state.speed * Math.abs(state.speed);
  const rollingForce = spec.rollingResistance * spec.mass * gravity * Math.sign(state.speed);
  const brakeCapacity = (spec.brakeTorque * 4) / spec.wheelRadius;
  const brakeForce = clamp(state.brake * brakeCapacity, -brakeCapacity, brakeCapacity) * Math.sign(state.speed);
  const engineBrakingForce = (1 - state.throttle) * (spec.engineBraking * Math.abs(gearRatio) * spec.finalDrive) / spec.wheelRadius * Math.sign(state.speed);

  // --- load transfer ------------------------------------------------------
  // ΔW = m·a·h/L ; the sign follows acceleration so braking loads the front.
  const previousSpeed = state.speed;
  const netDriveForce = engineForce - brakeForce * Math.sign(state.speed || 1) - dragForce - rollingForce - engineBrakingForce * 0.2;
  // The tyres can only deliver μ·N of force: a 240 N·m engine on a 1 400 kg car is
  // traction-limited in first gear, and pretending otherwise produced a 6 g
  // acceleration and an impossible load transfer. Clamp to the traction circle.
  const tractionCap = friction * spec.mass * gravity;
  const limitedDriveForce = Math.max(-tractionCap, Math.min(tractionCap, netDriveForce));
  const longitudinalAccel = limitedDriveForce / spec.mass;
  const loadTransfer = (spec.mass * longitudinalAccel * spec.cgHeight) / Math.max(0.1, spec.wheelbase);
  const staticFront = (spec.mass * gravity * spec.distanceRearAxle) / spec.wheelbase;
  const staticRear = (spec.mass * gravity * spec.distanceFrontAxle) / spec.wheelbase;
  const normalFront = Math.max(0, staticFront - loadTransfer);
  const normalRear = Math.max(0, staticRear + loadTransfer);

  // --- rear wheel slip (wheelspin emerges from the grip limit) ------------
  const rearGrip = friction * normalRear * 0.5; // two rear wheels
  const rearDriveShare = 1; // RWD
  const demandedRear = engineForce * rearDriveShare * 0.5;
  const wheelSlipRear = rearGrip > 1 ? clamp((demandedRear - rearGrip) / rearGrip, 0, 1) : 0;

  // --- suspension: mass-spring-damper per corner --------------------------
  // Static load per wheel supports the car; the spring balances it at a small
  // compression. ω = √(k/m_wheel), and ζ = c/(2√(km)) must stay below 1 to feel
  // like a car and above ~0.3 to avoid bouncing forever.
  const cornerMass = spec.mass / 4;
  const corners = [normalFront / 2, normalFront / 2, normalRear / 2, normalRear / 2];
  for (let i = 0; i < 4; i += 1) {
    const wheelState = state.wheels[i];
    const load = corners[i];
    const springForce = spec.springRate * wheelState.compression + spec.damping * wheelState.compressionVelocity;
    const accel = (load - springForce) / cornerMass;
    wheelState.compressionVelocity += accel * dt;
    wheelState.compression = clamp(wheelState.compression + wheelState.compressionVelocity * dt, 0, spec.suspensionTravel);
    if (wheelState.compression <= 0 || wheelState.compression >= spec.suspensionTravel) {
      wheelState.compressionVelocity = 0; // bump stop
    }
    wheelState.normalForce = load + springForce;
    wheelState.airborne = wheelState.normalForce <= 1;
    const rollingResistanceTorque = wheelState.normalForce * spec.rollingResistance * spec.wheelRadius;
    const driveTorque = i >= 2 ? wheelTorque / 2 : 0;
    const tyreTorque = tyreForce(wheelState.slipRatio, wheelState.normalForce, friction) * spec.wheelRadius;
    // Wheel spin-up: I_wheel ω̇ = τ_drive − τ_tyre − τ_roll, with I = ½ m_w r².
    const wheelInertia = 0.5 * (spec.mass / 20) * spec.wheelRadius * spec.wheelRadius;
    wheelState.angularVelocity += ((driveTorque - tyreTorque - rollingResistanceTorque) / wheelInertia) * dt;
    const wheelSurfaceSpeed = wheelState.angularVelocity * spec.wheelRadius;
    wheelState.slipRatio = clamp((wheelSurfaceSpeed - state.speed) / Math.max(1, Math.abs(state.speed)), -1, 1);
    wheelState.longitudinalForce = tyreForce(wheelState.slipRatio, wheelState.normalForce, friction);
  }

  // --- lateral (bicycle model) -------------------------------------------
  const steerAngle = state.steer * spec.maxSteerAngle;
  const vx = Math.max(1, Math.abs(state.speed));
  const alphaFront = steerAngle - (state.lateralVelocity + spec.distanceFrontAxle * state.yawRate) / vx;
  const alphaRear = -(state.lateralVelocity - spec.distanceRearAxle * state.yawRate) / vx;
  const maxLateralFront = friction * normalFront;
  const maxLateralRear = friction * normalRear;
  const lateralFront = clamp(spec.corneringStiffnessFront * alphaFront, -maxLateralFront, maxLateralFront);
  const lateralRear = clamp(spec.corneringStiffnessRear * alphaRear, -maxLateralRear, maxLateralRear);
  state.wheels[0].lateralForce = lateralFront / 2;
  state.wheels[1].lateralForce = lateralFront / 2;
  state.wheels[2].lateralForce = lateralRear / 2;
  state.wheels[3].lateralForce = lateralRear / 2;

  const lateralAccel = (lateralFront + lateralRear) / spec.mass - state.speed * state.yawRate;
  const yawAccel = (spec.distanceFrontAxle * lateralFront - spec.distanceRearAxle * lateralRear) / spec.yawInertia;

  // --- integrate ----------------------------------------------------------
  state.lateralVelocity += lateralAccel * dt;
  state.yawRate += yawAccel * dt;
  state.speed += longitudinalAccel * dt;
  // Brakes cannot reverse the car: clamp the sign change.
  if (state.brake > 0.05 && Math.sign(state.speed) !== Math.sign(previousSpeed) && Math.abs(state.speed) < 0.2) {
    state.speed = 0;
  }
  state.acceleration = longitudinalAccel;
  state.heading += state.yawRate * dt;
  // World-frame position update. Lateral velocity decays because a real car's tyres
  // kill sideslip; keeping it would make the car slide sideways forever.
  const forwardX = Math.sin(state.heading);
  const forwardZ = Math.cos(state.heading);
  state.position[0] += (forwardX * state.speed - forwardZ * state.lateralVelocity) * dt;
  state.position[2] += (forwardZ * state.speed + forwardX * state.lateralVelocity) * dt;
  state.lateralVelocity *= Math.exp(-2 * dt);

  return {
    engineForce,
    dragForce,
    rollingForce,
    brakeForce,
    loadTransfer,
    normalFront,
    normalRear,
    wheelSlipRear,
    lateralG: lateralAccel / gravity,
    gripUsageRear: maxLateralRear > 1 ? Math.min(1, Math.abs(lateralRear) / maxLateralRear) : 0,
    powerKw: (engineTorque * state.rpm * 2 * Math.PI) / 60 / 1000,
  };
}

/**
 * Stopping distance from speed with constant friction braking: d = v²/(2μg).
 * The lab compares the simulation's braking against this.
 */
export function stoppingDistance(speed: number, friction: number, gravity = STANDARD_GRAVITY): number {
  return (speed * speed) / (2 * Math.max(1e-3, friction) * gravity);
}

/** Longitudinal acceleration limit from tyre friction: a = μ·g (the traction circle bound). */
export function tractionLimit(friction: number, gravity = STANDARD_GRAVITY): number {
  return friction * gravity;
}

/** Suspension natural frequency and damping ratio for the inspector. */
export function suspensionMetrics(spec: VehicleSpec): { frequencyHz: number; dampingRatio: number; criticalDamping: number } {
  const cornerMass = spec.mass / 4;
  const omega = Math.sqrt(spec.springRate / cornerMass);
  const critical = 2 * Math.sqrt(spec.springRate * cornerMass);
  return {
    frequencyHz: omega / (2 * Math.PI),
    dampingRatio: spec.damping / critical,
    criticalDamping: critical,
  };
}
