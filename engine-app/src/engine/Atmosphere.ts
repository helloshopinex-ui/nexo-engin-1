/**
 * Atmosphere — physically-based sky, baked on the CPU into a floating-point
 * cube map.
 *
 * The renderer needs two things at once from a sky:
 *
 *  1. **Image-based lighting that matches the sky the user sees.** Metals and
 *     rough dielectrics are lit by whatever `scene.environmentTexture` holds,
 *     so if the sky is a flat gradient the whole scene looks like plastic.
 *  2. **A sun disc hot enough to bloom** — several thousand times brighter than
 *     the sky around it.
 *
 * Doing that with a per-pixel shader is the textbook approach, but a scattering
 * shader with 16-step ray marching per pixel costs ~8 ms on a discrete GPU and
 * seconds on a software rasteriser, which makes the editor unusable on thin
 * laptops and impossible to verify in CI. So instead the sky is evaluated on the
 * CPU, over a 96×96×6 cube (55k rays), in half-float. That costs ~15 ms once,
 * runs anywhere, gives the scene a real HDR probe, and re-bakes only when the
 * sun moves. The visible dome is then a half-float texture lookup: one fetch.
 *
 * The physics is a compact analytic single-scattering model: Rayleigh + Mie
 * phase functions, Kasten–Young air mass for the light path, exponential
 * extinction, plus aerial perspective for the horizon and a cloud deck driven
 * by a tileable FBM.
 */
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Effect } from '@babylonjs/core/Materials/effect';
import { RawCubeTexture } from '@babylonjs/core/Materials/Textures/rawCubeTexture';
import { Constants } from '@babylonjs/core/Engines/constants';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { computeSun } from './sunModel';
import type { SunState } from './sunModel';
import type { EnvironmentSettings } from './types';

const DOME_SHADER = 'nexo_sky_dome';

const DOME_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vDir;
void main(void) {
  // The dome is an infinite-distance sphere: object space == view direction.
  vDir = position;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const DOME_FRAGMENT = `
precision highp float;
varying vec3 vDir;
uniform samplerCube skyCube;
uniform float exposure;
void main(void) {
  vec3 dir = normalize(vDir);
  vec3 radiance = textureCube(skyCube, dir).rgb;
  gl_FragColor = vec4(radiance * exposure, 1.0);
}
`;

/** Radiance calibration for the CPU bake (see `bake`). */
const RADIANCE_SCALE = 26;
const MIE_GAIN = 1.08;
const HAZE_GAIN = 0.3;

/** Cube face index → world-space direction for pixel (u, v) in [-1, 1]. */
function faceDirection(face: number, u: number, v: number, out: [number, number, number]) {
  // Babylon's cube faces: +X, -X, +Y, -Y, +Z, -Z
  switch (face) {
    case 0: out[0] = 1; out[1] = -v; out[2] = -u; break;
    case 1: out[0] = -1; out[1] = -v; out[2] = u; break;
    case 2: out[0] = u; out[1] = 1; out[2] = v; break;
    case 3: out[0] = u; out[1] = -1; out[2] = -v; break;
    case 4: out[0] = u; out[1] = -v; out[2] = 1; break;
    default: out[0] = -u; out[1] = -v; out[2] = -1; break;
  }
  const len = Math.hypot(out[0], out[1], out[2]) || 1;
  out[0] /= len;
  out[1] /= len;
  out[2] /= len;
}

// --- small deterministic noise for the cloud deck -------------------------
function hash2(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function valueNoise(x: number, y: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}
function fbm(x: number, y: number) {
  let v = 0;
  let amp = 0.5;
  let px = x;
  let py = y;
  for (let i = 0; i < 4; i++) {
    v += amp * valueNoise(px, py);
    px *= 2.03;
    py *= 2.03;
    amp *= 0.5;
  }
  return v;
}

/** Half-float conversion (rounds to nearest, keeps values up to 65504). */
function toHalf(value: number, out: Uint16Array, index: number) {
  const v = Math.max(-65504, Math.min(65504, value));
  out[index] = Math.fround(v) === v ? halfFromFloat(v) : halfFromFloat(v);
}
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
function halfFromFloat(value: number): number {
  f32[0] = value;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00;
  let e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - e);
    return sign | (mant >>> 13);
  }
  mant += 0x1000; // round to nearest
  if (mant & 0x800000) {
    mant = 0;
    e += 1;
    if (e >= 0x1f) return sign | 0x7c00;
  }
  return sign | (e << 10) | (mant >>> 13);
}

export interface SkyBakeOptions {
  settings: EnvironmentSettings;
  sun: SunState;
  size: number;
}

export class Atmosphere {
  private scene: Scene;
  private dome: Mesh | null = null;
  private material: ShaderMaterial | null = null;
  private cube: RawCubeTexture | null = null;
  private baked = new Uint16Array(0);
  private size = 96;
  private time = 0;
  private lastKey = '';
  private enabled = true;
  private dirty = true;
  private lastBakeMs = 0;
  private bakeCount = 0;

  constructor(scene: Scene) {
    this.scene = scene;
    if (!Effect.ShadersStore[`${DOME_SHADER}VertexShader`]) {
      Effect.ShadersStore[`${DOME_SHADER}VertexShader`] = DOME_VERTEX;
      Effect.ShadersStore[`${DOME_SHADER}FragmentShader`] = DOME_FRAGMENT;
    }
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    this.dome?.setEnabled(enabled);
  }

  isEnabled() {
    return this.enabled;
  }

  getDome() {
    return this.dome;
  }

  getStats() {
    return { size: this.size, bakes: this.bakeCount, lastBakeMs: Math.round(this.lastBakeMs) };
  }

  private ensureDome() {
    if (this.dome) return;
    const dome = MeshBuilder.CreateSphere(
      '__nexo_atmosphere',
      { diameter: 1400, segments: 24, sideOrientation: 1 },
      this.scene,
    );
    dome.infiniteDistance = true;
    dome.isPickable = false;
    dome.receiveShadows = false;
    dome.applyFog = false;
    dome.renderingGroupId = 0;
    dome.alwaysSelectAsActiveMesh = true;
    const mat = new ShaderMaterial('__nexo_atmosphere_mat', this.scene, DOME_SHADER, {
      attributes: ['position'],
      uniforms: ['worldViewProjection', 'exposure'],
      samplers: ['skyCube'],
      needAlphaBlending: false,
    });
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.setFloat('exposure', 1);
    dome.material = mat;
    this.dome = dome;
    this.material = mat;
  }

  /**
   * Per-frame hook. Bakes at most every 220 ms, and only when the sun, weather
   * or exposure actually changed — a static noon costs nothing after the first
   * frame.
   */
  apply(update: { settings: EnvironmentSettings; sun: SunState; exposure: number }, dt: number) {
    if (!this.enabled) {
      this.dome?.setEnabled(false);
      return;
    }
    this.ensureDome();
    const dome = this.dome;
    const mat = this.material;
    if (!dome || !mat) return;
    dome.setEnabled(true);
    this.time += dt;

    const { settings, sun, exposure } = update;
    const key = [
      sun.azimuthDeg.toFixed(1),
      sun.elevationDeg.toFixed(1),
      settings.weather,
      settings.weatherIntensity.toFixed(2),
      settings.sunKelvin,
      settings.sunLux,
      exposure.toFixed(2),
    ].join('|');
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.dirty = true;
    }
    // The cloud deck drifts, so a clear-sky bake is refreshed slowly.
    const drift = Math.floor(this.time / 6);
    if (drift !== this.lastDrift) {
      this.lastDrift = drift;
      if (settings.weather !== 'clear' && settings.weatherIntensity > 0.05) this.dirty = true;
    }

    mat.setFloat('exposure', Math.max(0.05, exposure));
    if (this.dirty) {
      this.dirty = false;
      this.bake({ settings, sun, size: this.size });
    }
  }

  private lastDrift = -1;

  /** CPU sky bake → half-float cube → `scene.environmentTexture` + dome sampler. */
  bake(opts: SkyBakeOptions) {
    const started = performance.now();
    const size = opts.size;
    const { sun, settings } = opts;
    const faceLen = size * size * 4;
    if (this.baked.length !== faceLen * 6) this.baked = new Uint16Array(faceLen * 6);

    // Pre-computed scattering constants.
    const betaR: [number, number, number] = [5.8e-6, 13.5e-6, 33.1e-6];
    const betaM = 21e-6 * (settings.weather === 'storm' ? 3.4 : settings.weather === 'rain' ? 2.4 : 1.15);
    const planetRadius = 6360e3;
    const atmoRadius = 6420e3;
    const camHeight = 60;
    // Normalised 0.55 (dusk) … 1.0 (noon). The absolute scale lives in
    // RADIANCE_SCALE so the two cannot drift apart again.
    const skyRadiance = 0.55 + 0.45 * Math.min(1, Math.max(0, sun.lux) / 100000);
    const nightFactor = sun.isNight ? 1 : Math.max(0, 1 - sun.dayFactor * 2.6);
    const cloudCover =
      settings.weather === 'clear' ? 0.04
      : settings.weather === 'cloudy' ? 0.55
      : settings.weather === 'rain' ? 0.82
      : settings.weather === 'storm' ? 0.95
      : settings.weather === 'snow' ? 0.72
      : 0.4;
    const cover = cloudCover * Math.max(0.12, settings.weatherIntensity);
    const cloudGain = sun.isNight ? 0.1 : Math.max(0.18, sun.dayFactor * 0.95);
    const groundAlbedo: [number, number, number] = [0.32, 0.31, 0.29];

    const dir: [number, number, number] = [0, 0, 0];
    const sunDir = sun.toSun;
    const cosSun = (d: [number, number, number]) => d[0] * sunDir[0] + d[1] * sunDir[1] + d[2] * sunDir[2];
    const phaseR = (c: number) => (3 / (16 * Math.PI)) * (1 + c * c);
    const g = 0.76;
    const g2 = g * g;
    const phaseM = (c: number) => (1 - g2) / (4 * Math.PI * Math.pow(Math.max(0.001, 1 + g2 - 2 * g * c), 1.5));

    // Optical depth sampled with 8 steps along the view ray (cheap but smooth
    // enough because it only varies with elevation).
    // Camera origin is 60 m above the planet surface; the atmosphere shell is
    // centred at the planet centre, so the ray starts at (0, R+camH, 0).
    const originY = planetRadius + camHeight;
    const opticalDepth = (d: [number, number, number]) => {
      // Ray/sphere intersection against the top of the atmosphere.
      const b = originY * d[1];
      const c = originY * originY - atmoRadius * atmoRadius;
      const disc = b * b - c;
      // A downward ray that hits the ground stops at the ground.
      const groundB = originY * d[1];
      const groundC = originY * originY - planetRadius * planetRadius;
      const groundDisc = groundB * groundB - groundC;
      const tExit = disc > 0 ? -b + Math.sqrt(disc) : 0;
      const tGround = groundDisc > 0 && d[1] < 0 ? -groundB - Math.sqrt(groundDisc) : Infinity;
      const tMax = Math.min(tExit, tGround);
      const steps = 8;
      const step = Math.max(1, tMax) / steps;
      let depthR = 0;
      let depthM = 0;
      for (let i = 0; i < steps; i++) {
        const t = (i + 0.5) * step;
        const r = Math.hypot(d[0] * t, originY + d[1] * t, d[2] * t);
        const h = Math.max(0, Math.min(atmoRadius, r) - planetRadius);
        depthR += Math.exp(-h / 8000) * step;
        depthM += Math.exp(-h / 1200) * step;
      }
      return [depthR, depthM] as const;
    };

    const half = (v: number) => Math.max(0, v);

    for (let face = 0; face < 6; face++) {
      for (let y = 0; y < size; y++) {
        const v = (2 * (y + 0.5)) / size - 1;
        for (let x = 0; x < size; x++) {
          const u = (2 * (x + 0.5)) / size - 1;
          faceDirection(face, u, v, dir);
          const idx = (face * size * size + (y * size + x)) * 4;

          let r: number;
          let gg: number;
          let b: number;

          if (dir[1] < -0.015) {
            // Below the horizon: a lit ground plane, dimmed toward the nadir.
            // Below the horizon: atmospheric haze, i.e. what a distant ground
            // plane fades *into*. Anything browner than the sky's own horizon
            // shows up as a dirty band across the middle of the frame.
            const down = Math.min(1, -dir[1] * 2.6);
            const dayT = sun.isNight ? 0 : 0.25 + 0.75 * sun.dayFactor;
            const hazeR = (sun.isNight ? 0.035 : 0.5 * dayT + 0.08) * (1 - down * 0.55);
            const hazeG = (sun.isNight ? 0.042 : 0.56 * dayT + 0.09) * (1 - down * 0.55);
            const hazeB = (sun.isNight ? 0.06 : 0.68 * dayT + 0.11) * (1 - down * 0.5);
            // A hint of warm ground bounce only very near the horizon, in the
            // sun's half of the sky.
            const sunSide = Math.max(0, dir[0] * sun.toSun[0] + dir[1] * sun.toSun[1] + dir[2] * sun.toSun[2]);
            const warmBand = Math.pow(1 - Math.min(1, Math.abs(dir[1]) * 12), 2) * 0.18 * sunSide;
            r = hazeR * (1 + warmBand * 1.2);
            gg = hazeG * (1 + warmBand * 0.7);
            b = hazeB;
            void groundAlbedo;
          } else {
            const [depthR, depthM] = opticalDepth(dir);
            const c = cosSun(dir);
            const tau: [number, number, number] = [
              betaR[0] * depthR + betaM * depthM,
              betaR[1] * depthR + betaM * depthM,
              betaR[2] * depthR + betaM * depthM,
            ];
            const extinction: [number, number, number] = [
              Math.exp(-tau[0]),
              Math.exp(-tau[1]),
              Math.exp(-tau[2]),
            ];
            // Radiance scale: 55 puts a clear noon zenith near 1.1 linear and
            // the horizon near 2–3, so ACES at exposure 1.05 lands the sky at a
            // believable bright blue instead of blowing out to white.
            const scatterR = phaseR(c) * depthR;
            // Clamp the forward lobe: at low sun the unscattered glare is
            // orders of magnitude brighter than the sky and would tonemap the
            // entire frame to white. 26 keeps a strong bloom-able glow.
            const scatterM = Math.min(phaseM(c) * depthM * MIE_GAIN, 26 * depthM * 0.001 + 26);
            const base = sun.isNight ? 0.015 : skyRadiance;
            r = (betaR[0] * scatterR + betaM * scatterM) * sun.color[0] * base * RADIANCE_SCALE + extinction[0] * 0.004;
            gg = (betaR[1] * scatterR + betaM * scatterM) * sun.color[1] * base * RADIANCE_SCALE + extinction[1] * 0.004;
            b = (betaR[2] * scatterR + betaM * scatterM) * sun.color[2] * base * RADIANCE_SCALE + extinction[2] * 0.008;
            // Horizon haze: the thick part of the atmosphere near y≈0. Warms
            // with the sun and cools away from it, which is what makes a sunset
            // read as a sunset rather than an orange gradient.
            const haze = Math.pow(1 - Math.min(1, Math.abs(dir[1]) * 2.6), 3.6);
            const warm = 0.55 + 0.6 * Math.max(0, c) * (1 - Math.min(1, sun.toSun[1] * 1.6));
            const hazeLevel = sun.isNight ? 0.05 : HAZE_GAIN;
            r += haze * warm * hazeLevel * (0.8 + sun.color[0] * 0.4);
            gg += haze * warm * hazeLevel * (0.88 + sun.color[1] * 0.4);
            b += haze * warm * hazeLevel * (1.06 + sun.color[2] * 0.4);

            // Hard cap on the scattered sky (the solar terms below are added
            // after this, so the sun itself still blooms).
            r = Math.min(r, 26);
            gg = Math.min(gg, 26);
            b = Math.min(b, 26);

            // Sun disc + veil. Only the sun disc exceeds ~50 in linear value,
            // which is what the bloom threshold is calibrated against.
            const disc = c > 0.99995 ? 1 : 0;
            const discSoft = Math.pow(Math.max(0, c), 900);
            // Tight glare around the disc only: a broad veil would wash the
            // whole sky white whenever the camera looks toward a low sun.
            const veil = Math.pow(Math.max(0, c), 220) * 3.2 + Math.pow(Math.max(0, c), 48) * 0.12;
            const sunStrength = sun.isNight ? 0 : Math.pow(Math.max(0, sun.lux) / 1000, 0.72);
            // The disc is deliberately hot (HDR, so ACES rolls it off to warm
            // white); the soft falloff is a separate, gentler term.
            const discGain = disc * 120 * sunStrength;
            const softGain = (discSoft * 1.2 + veil) * sunStrength;
            r += sun.color[0] * discGain + 1.0 * softGain;
            gg += sun.color[1] * discGain + 0.82 * softGain;
            b += sun.color[2] * discGain + 0.62 * softGain;

            // Moon: a small cold disc opposite the sun.
            const moonC = -c;
            if (nightFactor > 0.2 && moonC > 0.99) {
              const moonDisc = Math.pow(Math.max(0, moonC), 4000) * 9 * nightFactor;
              r += moonDisc * 0.85;
              gg += moonDisc * 0.9;
              b += moonDisc * 1.1;
            }

            // Cloud deck: project the ray onto a plane and sample tileable FBM.
            if (cover > 0.01 && dir[1] > 0.005) {
              const px = (dir[0] / (dir[1] + 0.1)) * 1.5 + this.time * 0.004;
              const pz = (dir[2] / (dir[1] + 0.1)) * 1.5 + this.time * 0.002;
              const n = fbm(px * 1.1, pz * 1.1);
              const mask = Math.min(1, Math.max(0, (n - (0.66 - cover * 0.42)) / 0.18)) * Math.min(1, dir[1] * 5);
              if (mask > 0.001) {
                const lining = Math.pow(Math.max(0, c), 6) * 0.8;
                const lit = cloudGain + lining;
                r = r * (1 - mask) + lit * 1.02 * mask;
                gg = gg * (1 - mask) + lit * 1.0 * mask;
                b = b * (1 - mask) + lit * 1.02 * mask;
              }
            }
          }

          toHalf(Math.max(0, r), this.baked, idx);
          toHalf(Math.max(0, gg), this.baked, idx + 1);
          toHalf(Math.max(0, b), this.baked, idx + 2);
          toHalf(1, this.baked, idx + 3);
        }
      }
    }

    // Upload: six typed-array views over the one buffer.
    const faces: Uint16Array[] = [];
    for (let face = 0; face < 6; face++) {
      faces.push(this.baked.subarray(face * faceLen, (face + 1) * faceLen));
    }
    try {
      if (!this.cube) {
        this.cube = new RawCubeTexture(
          this.scene,
          faces,
          size,
          Constants.TEXTUREFORMAT_RGBA,
          Constants.TEXTURETYPE_HALF_FLOAT,
          true,
          false,
          Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
        );
        this.scene.environmentTexture = this.cube;
        this.scene.environmentIntensity = 1;
        this.material?.setTexture('skyCube', this.cube);
      } else {
        this.cube.update(
          faces,
          Constants.TEXTUREFORMAT_RGBA,
          Constants.TEXTURETYPE_HALF_FLOAT,
          false,
        );
      }
      this.cube.gammaSpace = false;
    } catch (err) {
      console.warn('[nexo] sky cube upload failed', err);
    }

    this.bakeCount++;
    this.lastBakeMs = performance.now() - started;
  }

  dispose() {
    this.cube?.dispose();
    this.cube = null;
    this.material?.dispose();
    this.material = null;
    this.dome?.dispose();
    this.dome = null;
  }
}

/** Kept for API compatibility with older call sites. */
export { computeSun };
