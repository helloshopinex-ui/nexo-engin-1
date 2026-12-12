/**
 * Vector, matrix and quaternion mathematics for the simulation core.
 *
 * Written as plain functions over small readonly tuples because the physics solver
 * runs at 60–240 Hz over hundreds of bodies: allocating classes or Babylon vectors
 * per operation is the difference between a stable frame and a GC hitch. These are
 * pure, allocation-light and fully unit-tested.
 *
 * Conventions:
 *   - right-handed world, +Y up, metres
 *   - quaternions are (x, y, z, w) with w the scalar part, unit length
 *   - rotations of a vector apply the quaternion as q·v·q⁻¹
 */

export type V3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];

export const ZERO: V3 = [0, 0, 0];
export const UP: V3 = [0, 1, 0];

export function v3(x = 0, y = 0, z = 0): V3 {
  return [x, y, z];
}

export function add(a: V3, b: V3): V3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(a: V3, s: number): V3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

/** Component-wise product. */
export function mul(a: V3, b: V3): V3 {
  return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
}

export function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: V3, b: V3): V3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function lengthSq(a: V3): number {
  return a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
}

export function length(a: V3): number {
  return Math.sqrt(lengthSq(a));
}

export function distance(a: V3, b: V3): number {
  return length(sub(a, b));
}

/** Normalises; returns zero for a zero-length input rather than NaN. */
export function normalize(a: V3): V3 {
  const l = length(a);
  if (l < 1e-12) return [0, 0, 0];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function lerpV3(a: V3, b: V3, t: number): V3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Linear interpolation — used for render interpolation between physics steps. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function maxComponent(a: V3): number {
  return Math.max(a[0], a[1], a[2]);
}

export function isFiniteV3(a: V3): boolean {
  return Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2]);
}

/** True when every component is within `tol` of b — used by the physics test lab. */
export function approxEqual(a: V3, b: V3, tol: number): boolean {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

// --- quaternions -----------------------------------------------------------

export const QUAT_IDENTITY: Quat = [0, 0, 0, 1];

export function quatFromAxisAngle(axis: V3, angleRad: number): Quat {
  const n = normalize(axis);
  const half = angleRad / 2;
  const s = Math.sin(half);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(half)];
}

export function quatMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function quatConjugate(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatNormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  if (l < 1e-12) return QUAT_IDENTITY;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Rotates a vector by a unit quaternion: v' = q v q⁻¹. */
export function quatRotate(q: Quat, v: V3): V3 {
  const [qx, qy, qz, qw] = q;
  // t = 2 (q_vec × v)
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

/**
 * Integrates an angular velocity over dt: q ← q + ½·ω_q·q·dt, renormalised.
 *
 * This is the standard first-order quaternion integration used by rigid-body
 * engines. Renormalising every step is not optional — without it the rotation
 * matrix silently gains scale and objects visibly shrink or shear after a minute.
 */
export function quatIntegrate(q: Quat, omega: V3, dt: number): Quat {
  const wq: Quat = [omega[0], omega[1], omega[2], 0];
  const dq = quatMul(wq, q);
  const next: Quat = [
    q[0] + 0.5 * dq[0] * dt,
    q[1] + 0.5 * dq[1] * dt,
    q[2] + 0.5 * dq[2] * dt,
    q[3] + 0.5 * dq[3] * dt,
  ];
  return quatNormalize(next);
}

/**
 * Inverse of `quatFromEuler` for the YXZ convention (yaw · pitch · roll).
 *
 * Derived from the rotation matrix R = Ry(yaw)·Rx(pitch)·Rz(roll):
 *   R[1][2] = −sin(pitch)          ⇒ pitch = asin(−R12)
 *   R[1][0] =  cos(pitch)·sin(roll)⇒ roll  = atan2(R10, R11)
 *   R[0][2] =  sin(yaw)·cos(pitch) ⇒ yaw   = atan2(R02, R22)
 * An earlier version mixed in XZY formulas and the round-trip test caught it.
 */
export function quatToEuler(q: Quat): V3 {
  const m = mat3FromQuat(q);
  const r02 = m[2], r10 = m[3], r11 = m[4], r12 = m[5], r22 = m[8];
  const pitch = Math.asin(clamp(-r12, -1, 1));
  const roll = Math.atan2(r10, r11);
  const yaw = Math.atan2(r02, r22);
  return [pitch, yaw, roll];
}

export function quatFromEuler(euler: V3): Quat {
  const [pitch, yaw, roll] = euler;
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  return quatNormalize([
    cy * sp * cr + sy * cp * sr,
    sy * cp * cr - cy * sp * sr,
    cy * cp * sr - sy * sp * cr,
    cy * cp * cr + sy * sp * sr,
  ]);
}

// --- matrices --------------------------------------------------------------

/** Row-major 3×3 matrix as 9 numbers: row 0 is the first three entries. */
export type Mat3 = readonly number[];

export const MAT3_IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mat3FromQuat(q: Quat): Mat3 {
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy),
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy),
  ];
}

export function mat3Identity(): Mat3 {
  return MAT3_IDENTITY;
}

/** Diagonal 3×3 — every inertia tensor starts life as one of these. */
export function mat3Diagonal(ix: number, iy: number, iz: number): Mat3 {
  return [ix, 0, 0, 0, iy, 0, 0, 0, iz];
}

export function mat3MulVec(m: Mat3, v: V3): V3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

export function mat3Transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

/**
 * Inverse of a 3×3. Returns null when the matrix is singular (det ≈ 0), which for
 * an inertia tensor means a degenerate shape — the caller must handle it instead
 * of producing infinities.
 */
export function mat3Inverse(m: Mat3): Mat3 | null {
  const det =
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (Math.abs(det) < 1e-18) return null;
  const inv = 1 / det;
  return [
    (m[4] * m[8] - m[5] * m[7]) * inv,
    (m[2] * m[7] - m[1] * m[8]) * inv,
    (m[1] * m[5] - m[2] * m[4]) * inv,
    (m[5] * m[6] - m[3] * m[8]) * inv,
    (m[0] * m[8] - m[2] * m[6]) * inv,
    (m[2] * m[3] - m[0] * m[5]) * inv,
    (m[3] * m[7] - m[4] * m[6]) * inv,
    (m[1] * m[6] - m[0] * m[7]) * inv,
    (m[0] * m[4] - m[1] * m[3]) * inv,
  ];
}

/**
 * Rotates an inertia tensor from body space into world space: I_world = R I_body Rᵀ.
 * Rigid-body rotation is only correct with this; using the body-space tensor
 * directly makes spinning tops and rolling wheels behave impossibly.
 */
export function mat3RotateInertia(rotation: Mat3, inertia: Mat3): Mat3 {
  return mat3Mul(mat3Mul(rotation, inertia), mat3Transpose(rotation));
}

/** Largest element of a vector's absolute value — used for sleeping thresholds. */
export function maxAbs(a: V3): number {
  return Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]));
}

/** Reflects v about a unit normal n: v' = v − 2(v·n)n. */
export function reflect(v: V3, n: V3): V3 {
  const d = 2 * dot(v, n);
  return [v[0] - d * n[0], v[1] - d * n[1], v[2] - d * n[2]];
}

/** Removes the component along n from v. */
export function projectOnPlane(v: V3, n: V3): V3 {
  const d = dot(v, n);
  return [v[0] - d * n[0], v[1] - d * n[1], v[2] - d * n[2]];
}
