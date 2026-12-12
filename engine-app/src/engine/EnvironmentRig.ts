import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { RenderingManager } from './RenderingManager';
import { Atmosphere } from './Atmosphere';
import { computeSun } from './sunModel';
import type { SunState } from './sunModel';
import type { EnvironmentSettings } from './types';

/**
 * Sky, sun, fog, weather and the day/night cycle.
 *
 * The heavy lifting lives in `Atmosphere` (a scattering shader plus a baked HDR
 * probe) and `LightingRig` (a lux-based sun). This class is the conductor: it
 * maps the declarative `EnvironmentSettings` onto those systems, keeps the
 * clear colour / fog / underwater tint in agreement with the sky, and owns the
 * clock that advances the sun when a day/night cycle is enabled.
 */
const WEATHER_FOG_BOOST: Record<EnvironmentSettings['weather'], number> = {
  clear: 0,
  cloudy: 0.35,
  rain: 1.1,
  snow: 0.75,
  fog: 3.2,
  storm: 1.8,
};

export class EnvironmentRig {
  private sys: RenderingManager;
  readonly atmosphere: Atmosphere;
  private skyMat: PBRMaterial | null = null;
  private skybox: Mesh | null = null;
  private time = 0;
  private settings: EnvironmentSettings | null = null;
  private sun: SunState = computeSun({ timeOfDay: 9.4 });
  private underwater = false;
  private lastLookKey = '';
  /** Photo sky: a dome textured with the reference image (photo pipeline only). */
  private photoDome: Mesh | null = null;
  private photoMat: PBRMaterial | null = null;
  private photoTex: Texture | null = null;
  private photoKey = '';

  constructor(sys: RenderingManager) {
    this.sys = sys;
    this.atmosphere = new Atmosphere(sys.sceneOrThrow);
  }

  apply(settings: EnvironmentSettings) {
    this.settings = { ...settings };
    this.atmosphere.setEnabled(settings.atmosphericSky);
    this.update(0, true);
  }

  getSun(): SunState {
    return this.sun;
  }

  /**
   * Sky radiance → exposure. A physical sun spans four orders of magnitude
   * between noon and dusk, so the "camera" adapts: this is the auto-exposure
   * pass, done on the CPU where it costs nothing.
   */
  private exposureFor(env: EnvironmentSettings, sun: SunState): number {
    const base = env.exposure;
    if (!env.autoExposure) return base;
    const adaptation = Math.pow(1 / Math.max(0.25, sun.dayFactor * 0.85 + 0.15), 0.38);
    const nightLift = sun.isNight ? 1.35 : 1;
    return Math.max(0.18, Math.min(6, base * adaptation * nightLift));
  }

  update(dt: number, force = false) {
    const s = this.settings;
    if (!s) return;
    const scene = this.sys.scene;
    if (!scene) return;

    if (s.dayNightCycle && !force) {
      this.time += dt * s.dayNightSpeed * 0.25;
      if (this.time >= 24) this.time -= 24;
    }
    const hour = s.dayNightCycle ? (((s.timeOfDay + this.time) % 24) + 24) % 24 : s.timeOfDay;
    const env: EnvironmentSettings = s.dayNightCycle ? { ...s, timeOfDay: hour } : s;

    // Sun + lights.
    this.sys.lighting?.apply(env);
    const sun = this.sys.lighting?.getSunState() ?? this.sun;
    this.sun = sun;

    const exposure = this.exposureFor(env, sun);

    // A photo sky is unlit and cannot feed the IBL probe, so a scene rebuilt from
    // a photograph would be lit by the sun alone — everything facing away from it
    // falls to near-black and the whole rebuild looks like dusk. The hemispheric
    // fill is pushed up to the level an open sky actually provides.
    if (this.photoDome && this.sys.lighting) {
      this.sys.lighting.ambient.intensity = Math.max(this.sys.lighting.ambient.intensity, 0.62);
    }

    // Photo sky: the reference image replaces the procedural dome. The dome is
    // still lit by the physical sun, so shadows and speculars stay coherent —
    // only the background (and therefore the horizon) comes from the photo.
    this.applyPhotoSky(s.skyImage);

    // Sky dome + HDR environment probe.
    if (this.atmosphere.isEnabled()) {
      this.atmosphere.apply({ settings: env, sun, exposure }, dt);
    } else if (this.skybox && this.skyMat) {
      // Legacy gradient fallback (weak GPUs / atmosphericSky off).
      const day = sun.dayFactor;
      const horizon = sun.isNight ? [0.03, 0.045, 0.08] : [0.62 * day + 0.1, 0.7 * day + 0.1, 0.86 * day + 0.12];
      this.skyMat.emissiveColor = new Color3(horizon[0], horizon[1], horizon[2]).scale(1 + day * 0.35);
    }

    // Fog and clear colour follow the horizon, not a constant: that is what
    // makes distant geometry dissolve into the sky instead of into grey.
    const fogBase = sun.isNight ? [0.035, 0.045, 0.07] : [0.58, 0.66, 0.79];
    const warm = 1 - sun.dayFactor;
    const fogTint: [number, number, number] = [
      fogBase[0] * (1 - warm * 0.25) + sun.color[0] * warm * 0.3,
      fogBase[1] * (1 - warm * 0.3) + sun.color[1] * warm * 0.22,
      fogBase[2],
    ];
    const wetness = WEATHER_FOG_BOOST[s.weather] ?? 0;
    scene.fogMode = s.volumetricFog ? 3 /* FOGMODE_EXP2 */ : 0;
    scene.fogDensity = s.fogDensity * (1 + wetness);
    // A photo rebuild measures its own horizon colour, and the fog has to be
    // exactly that colour or the geometry fades into a haze the photograph never
    // had. Everywhere else the computed sky tint is the better default (it
    // follows the sun through the day), so the override is scoped to photo skies.
    const measuredFog = s.skyImage ? s.fogColor : null;
    scene.fogColor = measuredFog
      ? new Color3(measuredFog[0], measuredFog[1], measuredFog[2])
      : new Color3(fogTint[0], fogTint[1], fogTint[2]);
    scene.fogStart = 20;
    scene.fogEnd = 520;

    // Underwater: a submerged camera gets a tinted, denser fog and a teal clear
    // colour, which is what actually sells "you are in the water".
    const cam = this.sys.camera?.position;
    const underwater = cam ? this.sys.water.underwaterAt([cam.x, cam.y, cam.z]) : { active: false, color: new Color3(0, 0, 0), depth: 0 };
    if (underwater.active) {
      const depthFade = Math.max(0.02, 1 - Math.min(1, underwater.depth / 12));
      scene.fogMode = 3;
      scene.fogDensity = 0.22;
      scene.fogColor = underwater.color;
      scene.clearColor = new Color4(underwater.color.r, underwater.color.g, underwater.color.b, 1);
      scene.ambientColor = new Color3(0.16 * depthFade, 0.3 * depthFade, 0.36 * depthFade);
      this.underwater = true;
    } else {
      if (this.underwater) scene.ambientColor = new Color3(0.2, 0.21, 0.23);
      scene.clearColor = new Color4(scene.fogColor.r, scene.fogColor.g, scene.fogColor.b, 1);
      this.underwater = false;
    }

    // Rebuilding the post pipeline allocates render targets and recompiles
    // shaders, so it only happens when the look actually changed. Exposure is
    // the one value that moves every frame (auto-exposure), so it is pushed
    // through the cheap uniform path instead.
    const lookKey = JSON.stringify([
      env.ssao, env.ssaoStrength, env.ssr, env.ssrStrength, env.bloom,
      env.bloomThreshold, env.bloomWeight, env.bloomKernel, env.toneMapping,
      env.contrast, env.saturation, env.colorGrading, env.depthOfField,
      env.dofFocalLength, env.dofAperture, env.dofFocusDistance, env.fxaa,
      env.sharpen, env.shadowQuality,
    ]);
    if (lookKey !== this.lastLookKey) {
      this.lastLookKey = lookKey;
      this.sys.postfx.apply({ ...env, exposure }, this.sys.settings.renderer.quality);
      this.sys.postfx.setWeather(s.weather, s.weatherIntensity);
    } else {
      this.sys.postfx.setExposure(exposure);
    }
    this.sys.lighting?.syncFromScene();
  }

  /**
   * Paints the sky dome with a reference photo.
   *
   * Rebuilding a photograph as pure geometry can never look like the photo: the
   * sky, the horizon haze and the light direction carry most of the recognition,
   * and a procedural blue gradient next to a measured tan ground reads as
   * "generic 3D scene". So the photo's top band is mapped onto the inside of a
   * large dome — image-based backdrop, geometric foreground. The dome sits
   * outside every built-in prop (radius 1200) and is unaffected by fog, so it
   * behaves exactly like a skybox, not like a wall.
   */
  private applyPhotoSky(image: string | undefined) {
    const scene = this.sys.scene;
    if (!scene) return;
    const key = image ?? '';
    if (key === this.photoKey) return;
    this.photoKey = key;

    // Tear down the previous dome (a new photo, or back to the procedural sky).
    this.photoTex?.dispose();
    this.photoMat?.dispose();
    this.photoDome?.dispose();
    this.photoTex = null;
    this.photoMat = null;
    this.photoDome = null;
    if (!image) {
      this.atmosphere.setEnabled(this.settings?.atmosphericSky ?? true);
      return;
    }

    const tex = new Texture(image, scene, false, false);
    tex.coordinatesMode = Texture.FIXED_EQUIRECTANGULAR_MODE;
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    tex.hasAlpha = false;
    // No vertical flip: Babylon's dome builder already puts image row 0 at the
    // zenith, which is where the photographed sky belongs. (Flipping here put the
    // photo's ground at the top of the sky — measured, not assumed.)
    this.photoTex = tex;

    // Unlit: the sky is a photograph, not a surface that receives the sun. A
    // StandardMaterial in emissive-only mode renders black on this pipeline,
    // and a lit material would re-light the photograph with the very sun whose
    // position it is supposed to describe.
    const mat = new PBRMaterial('photo-sky', scene);
    mat.unlit = true;
    mat.albedoTexture = tex;
    mat.backFaceCulling = false;
    mat.disableLighting = true;
    mat.fogEnabled = false;
    mat.metallic = 0;
    mat.roughness = 1;
    this.photoMat = mat;

    const dome = CreateSphere('photo-sky-dome', { diameter: 2400, segments: 32, sideOrientation: 1 }, scene);
    dome.material = mat;
    dome.isPickable = false;
    dome.infiniteDistance = true;
    dome.applyFog = false;
    dome.renderingGroupId = 0;
    this.photoDome = dome;

    // The photographed sky is the only sky there is: the scattering shader would
    // draw on top of it.
    this.atmosphere.setEnabled(false);
  }

  /** Sky dome reference for reflections / water. */
  getSkyDome(): Mesh | null {
    return this.skybox;
  }

  dispose() {
    this.photoTex?.dispose();
    this.photoMat?.dispose();
    this.photoDome?.dispose();
    this.photoTex = null;
    this.photoMat = null;
    this.photoDome = null;
    this.atmosphere.dispose();
    this.skyMat?.dispose();
    this.skybox?.dispose();
    this.skyMat = null;
    this.skybox = null;
  }
}

/** Re-exported for callers that only need the vector. */
export function sunVector(state: SunState): Vector3 {
  return new Vector3(state.toSun[0], state.toSun[1], state.toSun[2]);
}
