import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { CascadedShadowGenerator } from '@babylonjs/core/Lights/Shadows/cascadedShadowGenerator';
import type { Scene } from '@babylonjs/core/scene';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Light } from '@babylonjs/core/Lights/light';
import { computeSun } from './sunModel';
import type { SunState } from './sunModel';
import type { EnvironmentSettings } from './types';

export type ShadowQuality = 'off' | 'low' | 'medium' | 'high' | 'ultra';

interface ShadowEntry {
  key: string;
  generator: ShadowGenerator | CascadedShadowGenerator;
  mapSize: number;
}

/**
 * Physical sun + sky-fill rig.
 *
 * The sun is a real directional light whose colour, intensity and direction
 * come from `computeSun()` — a Kasten–Young air-mass model with Planckian
 * colour temperature and Rayleigh extinction. Intensity is expressed in lux and
 * converted to Babylon's unitless light units through a fixed exposure divisor,
 * so "noon in the tropics" is bright, "10 minutes after sunset" is amber and
 * dim, and the transition between them is continuous.
 *
 * Shadows are cascaded (3 cascades, PCF) and stabilised so they do not shimmer
 * while the camera orbits — the usual tell of an amateur real-time renderer.
 */
export class LightingRig {
  readonly sun: DirectionalLight;
  readonly ambient: HemisphericLight;
  readonly moon: DirectionalLight;
  private scene: Scene;
  private shadows: Map<string, ShadowEntry> = new Map();
  private shadowQuality: ShadowQuality = 'high';
  private state: SunState;
  /** Exposure divisor: lux → Babylon light intensity. */
  private luxScale = 42000;
  private lastSunKey = '';

  constructor(scene: Scene) {
    this.scene = scene;
    this.state = computeSun({ timeOfDay: 10.5 });

    const sun = new DirectionalLight('nexo_sun', new Vector3(-0.42, -1, -0.32), scene);
    sun.position = new Vector3(14, 26, 12);
    sun.intensity = 1.6;
    sun.diffuse = new Color3(1, 0.96, 0.9);
    sun.specular = new Color3(1, 0.98, 0.94);
    sun.shadowMinZ = 1;
    sun.shadowMaxZ = 220;
    sun.autoCalcShadowZBounds = false;
    this.sun = sun;

    // A dim moonlight keeps night scenes readable instead of pitch black; it
    // also means "night" is a design choice rather than a bug report.
    const moon = new DirectionalLight('nexo_moon', new Vector3(0.3, -1, 0.4), scene);
    moon.intensity = 0;
    moon.diffuse = new Color3(0.62, 0.72, 1);
    moon.specular = new Color3(0.5, 0.62, 0.95);
    moon.shadowEnabled = false;
    this.moon = moon;

    // Sky fill: a hemispheric light whose colour is the average sky radiance.
    // PBR materials get most of their ambient from the IBL probe, so this stays
    // low and only lifts the shadow side.
    const ambient = new HemisphericLight('nexo_ambient', new Vector3(0, 1, 0), scene);
    ambient.intensity = 0.22;
    ambient.diffuse = new Color3(0.55, 0.63, 0.78);
    ambient.groundColor = new Color3(0.18, 0.17, 0.16);
    this.ambient = ambient;

    this.createSunShadows(2048);
  }

  getSunState(): SunState {
    return this.state;
  }

  /**
   * Drives the rig from environment settings. Cheap enough to call every frame:
   * it early-outs when nothing the sun depends on changed.
   */
  apply(env: EnvironmentSettings) {
    const state = computeSun({
      timeOfDay: env.timeOfDay,
      anchor: env.sunAnchor,
      azimuth: env.sunAzimuth,
      elevation: env.sunElevation,
      kelvin: env.sunKelvin,
      lux: env.sunLux,
    });
    this.state = state;

    const key = `${state.azimuthDeg.toFixed(2)}:${state.elevationDeg.toFixed(2)}:${state.lux.toFixed(0)}:${env.sunKelvin}:${env.sunLux}:${env.weather}:${env.weatherIntensity}`;
    if (key === this.lastSunKey) return;
    this.lastSunKey = key;

    const dir = new Vector3(state.direction[0], state.direction[1], state.direction[2]);
    const weathAttenuation =
      env.weather === 'storm' ? 0.28
      : env.weather === 'rain' ? 0.42
      : env.weather === 'cloudy' ? 0.62
      : env.weather === 'snow' ? 0.7
      : env.weather === 'fog' ? 0.55
      : 1;
    const weatherMix = 1 - Math.min(1, env.weatherIntensity) * (1 - weathAttenuation);

    this.sun.direction = dir;
    this.sun.position = new Vector3(
      -dir.x * 60 + 8,
      Math.max(4, -dir.y * 60),
      -dir.z * 60 + 8,
    );
    // Physical lux → engine intensity. `luxScale` is the exposure divisor; it is
    // the single knob that makes noon vs. dusk read correctly.
    this.sun.intensity = (state.lux / this.luxScale) * weatherMix;
    this.sun.diffuse = new Color3(state.color[0], state.color[1], state.color[2]);
    this.sun.specular = this.sun.diffuse.scale(1.04);
    this.sun.shadowMinZ = 1;
    this.sun.shadowMaxZ = 220;
    this.sun.shadowEnabled = state.lux > 40 && env.shadowQuality > 0;

    // The moon takes over the hard shadows at night, opposite the sun.
    const nightLux = state.isNight ? 0.55 : 0;
    this.moon.direction = new Vector3(-state.toSun[0] * 0.6 + 0.2, -0.9, -state.toSun[2] * 0.6 + 0.3).normalize();
    this.moon.intensity = nightLux * (1 - env.weatherIntensity * 0.5);
    this.moon.setEnabled(nightLux > 0);

    // Sky fill follows the sky's own colour: warm at sunset, deep blue at
    // night, and roughly neutral grey under overcast.
    const day = state.dayFactor;
    const skyTint = state.isNight
      ? [0.1, 0.13, 0.24]
      : [
          (0.34 + 0.5 * state.color[0]) * day + 0.06,
          (0.38 + 0.5 * state.color[1]) * day + 0.07,
          (0.5 + 0.42 * state.color[2]) * day + 0.1,
        ];
    this.ambient.diffuse = new Color3(skyTint[0], skyTint[1], skyTint[2]);
    this.ambient.groundColor = new Color3(skyTint[0] * 0.34, skyTint[1] * 0.33, skyTint[2] * 0.3);
    this.ambient.intensity = state.isNight ? 0.16 : 0.16 + day * 0.24;
  }

  /** Creates (or resizes) the cascaded shadow generator used by the scene sun. */
  createSunShadows(mapSize: number) {
    const existing = this.shadows.get('sun');
    if (existing && existing.mapSize === mapSize) return existing.generator;
    if (existing) {
      existing.generator.dispose();
      this.shadows.delete('sun');
    }
    try {
      const gen = new CascadedShadowGenerator(mapSize, this.sun);
      gen.numCascades = 3;
      gen.lambda = 0.92;
      gen.stabilizeCascades = true;
      gen.shadowMaxZ = 180;
      gen.bias = 0.0009;
      gen.normalBias = 0.008;
      gen.usePercentageCloserFiltering = true;
      gen.filteringQuality =
        mapSize >= 4096 ? CascadedShadowGenerator.QUALITY_HIGH : CascadedShadowGenerator.QUALITY_MEDIUM;
      // Contact hardening: near-field shadows are crisper than far ones, which
      // is what makes objects feel like they sit on the ground.
      gen.useContactHardeningShadow = true;
      gen.contactHardeningLightSizeUVRatio = 0.012;
      gen.darkness = 0.5;
      gen.transparencyShadow = true;
      this.shadows.set('sun', { key: 'sun', generator: gen, mapSize });
      return gen;
    } catch (err) {
      console.warn('[nexo] cascaded shadow generator unavailable, falling back to the standard map', err);
      try {
        const gen = new ShadowGenerator(mapSize, this.sun);
        gen.usePercentageCloserFiltering = true;
        gen.bias = 0.0009;
        gen.normalBias = 0.008;
        gen.darkness = 0.5;
        this.shadows.set('sun', { key: 'sun', generator: gen, mapSize });
        return gen;
      } catch (err2) {
        console.warn('[nexo] shadow generator unavailable', err2);
        return null;
      }
    }
  }

  getSunShadows(): ShadowGenerator | CascadedShadowGenerator | null {
    return this.shadows.get('sun')?.generator ?? null;
  }

  /**
   * Registers every shadow-casting mesh. Called from SceneSync after a rebuild:
   * a shadow map that only knows about half the scene is the most common
   * "my object has no shadow" bug.
   */
  syncShadowCasters(meshes: AbstractMesh[]) {
    const gen = this.getSunShadows();
    if (!gen) return;
    const wanted = new Set(meshes.filter((m) => m.isEnabled() && m.metadata?.nexoCastShadow !== false));
    try {
      const current = gen.getShadowMap()?.renderList ?? [];
      for (const mesh of current) {
        if (!wanted.has(mesh) || mesh.isDisposed()) gen.removeShadowCaster(mesh, false);
      }
      const stillThere = gen.getShadowMap()?.renderList ?? [];
      for (const mesh of wanted) {
        if (!stillThere.includes(mesh)) gen.addShadowCaster(mesh, false);
      }
    } catch {
      /* the render list is rebuilt next frame anyway */
    }
  }

  addShadowCaster(key: string, mesh: AbstractMesh) {
    const gen = this.getSunShadows();
    if (!gen) return;
    try {
      if (!gen.getShadowMap()?.renderList?.includes(mesh)) gen.addShadowCaster(mesh, false);
    } catch {
      /* non fatal */
    }
    void key;
  }

  removeShadowCaster(key: string, mesh: AbstractMesh) {
    const gen = this.getSunShadows();
    if (!gen) return;
    try {
      gen.removeShadowCaster(mesh, false);
    } catch {
      /* non fatal */
    }
    void key;
  }

  ensureShadowGenerator(key: string, light: Light, mapSize: number, cascaded: boolean): ShadowGenerator | CascadedShadowGenerator | null {
    const existing = this.shadows.get(key);
    if (existing) return existing.generator;
    try {
      const shadowLight = light as unknown as DirectionalLight;
      const gen = cascaded
        ? new CascadedShadowGenerator(mapSize, shadowLight)
        : new ShadowGenerator(mapSize, shadowLight);
      gen.usePercentageCloserFiltering = true;
      gen.bias = 0.001;
      gen.normalBias = 0.01;
      this.shadows.set(key, { key, generator: gen, mapSize });
      return gen;
    } catch (err) {
      console.warn('[nexo] could not create shadow generator', key, err);
      return null;
    }
  }

  setShadowQuality(quality: ShadowQuality) {
    this.shadowQuality = quality;
    this.sun.shadowEnabled = quality !== 'off';
  }

  getShadowQuality(): ShadowQuality {
    return this.shadowQuality;
  }

  /** Current sun shadow map edge in pixels (0 when shadows are off). */
  getSunShadowMapSize(): number {
    return this.shadows.get('sun')?.mapSize ?? 0;
  }

  /** Re-applies shadow settings after the scene changed (e.g. autosave load). */
  syncFromScene() {
    if (this.shadowQuality === 'off') this.sun.setEnabled(false);
    else this.sun.setEnabled(true);
  }

  dispose() {
    for (const entry of this.shadows.values()) {
      try {
        entry.generator.dispose();
      } catch {
        /* non fatal */
      }
    }
    this.shadows.clear();
    this.sun.dispose();
    this.moon.dispose();
    this.ambient.dispose();
  }
}
