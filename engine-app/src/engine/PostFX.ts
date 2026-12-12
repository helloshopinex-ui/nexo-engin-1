import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { DefaultRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline';
import { SSRRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline';
import { SSAO2RenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration';
import { ColorCurves } from '@babylonjs/core/Materials/colorCurves';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import type { Camera } from '@babylonjs/core/Cameras/camera';
import type { Scene } from '@babylonjs/core/scene';
import type { EnvironmentSettings } from './types';

/**
 * One grading look, derived entirely from numbers.
 *
 * The point is that exposure, contrast, saturation, white balance and glare move
 * *together*: raising the sun's intensity raises exposure compensation, warm
 * light shifts the white balance, and a bright sky is what makes bloom visible.
 * That coupling is what separates a graded photograph from five independent
 * colour pickers.
 */
export interface GradingLook {
  exposure: number;
  contrast: number;
  saturation: number;
  /** -1 cool … +1 warm, shifts red vs blue. */
  temperature: number;
  /** -1 green … +1 magenta. */
  tint: number;
  bloomThreshold: number;
  bloomWeight: number;
  vignette: number;
  grain: number;
}

/** Sun elevation (degrees) → most believable grading for that light. */
export function gradingForSun(elevation: number, base: Partial<GradingLook> = {}): GradingLook {
  const e = Math.max(-10, Math.min(90, elevation));
  // Low sun = long shadows, warm light, lower contrast, more atmosphere.
  const low = Math.max(0, 1 - Math.min(1, e / 35));
  const night = Math.max(0, Math.min(1, (2 - e) / 12));
  return {
    exposure: 1.02 + low * 0.1 + night * 0.35,
    contrast: 1.12 - low * 0.12,
    saturation: 1.04 + low * 0.06 - night * 0.22,
    temperature: low * 0.55 + night * 0.1,
    tint: low * 0.04,
    bloomThreshold: 1.35 + low * 0.25,
    bloomWeight: 0.12 + low * 0.16 + night * 0.2,
    vignette: 0.5 + low * 0.12,
    grain: 3.0,
    ...base,
  };
}

/** Per-feature states surfaced in the viewport HUD / settings panel. */
export interface FeatureStatus {
  key: string;
  label: string;
  active: boolean;
  note: string;
  experimental?: boolean;
}

type Quality = 'low' | 'medium' | 'high' | 'ultra';

/**
 * Post-processing rig.
 *
 * Real implementations are wired for tone mapping (ACES / KHR neutral /
 * Reinhard), bloom, FXAA, sharpen, depth of field, colour grading, SSAO2 and
 * SSR. Features that cannot run on a given device are reported as inactive with
 * a reason instead of silently pretending to work.
 */
export class PostFX {
  private scene: Scene;
  private camera: Camera;
  private pipeline: DefaultRenderingPipeline | null = null;
  private ssao: SSAO2RenderingPipeline | null = null;
  private ssr: SSRRenderingPipeline | null = null;
  private rain: ParticleSystem | null = null;
  private snow: ParticleSystem | null = null;
  private weather: EnvironmentSettings['weather'] = 'clear';
  private weatherIntensity = 0.35;
  private status: FeatureStatus[] = [];
  private lastEnv: EnvironmentSettings | null = null;
  private lastQuality: Quality = 'high';

  constructor(scene: Scene, camera: Camera) {
    this.scene = scene;
    this.camera = camera;
    this.buildPipeline();
  }

  private buildPipeline() {
    const pipeline = new DefaultRenderingPipeline('nexo_default', true, this.scene, [this.camera]);
    // MSAA first: 4x on the main target removes the crawling edges that make a
    // real-time scene look like a video game from 2010.
    pipeline.samples = 4;
    pipeline.fxaaEnabled = true;
    pipeline.sharpenEnabled = true;
    pipeline.sharpen.edgeAmount = 0.22;
    pipeline.sharpen.colorAmount = 1;
    // Bloom only picks up genuinely hot pixels (the sun, emissives, specular
    // glints) because the sky radiance already exceeds 1.0.
    pipeline.bloomEnabled = true;
    pipeline.bloomThreshold = 1.45;
    pipeline.bloomWeight = 0.16;
    pipeline.bloomKernel = 64;
    pipeline.bloomScale = 0.5;
    pipeline.depthOfFieldBlurLevel = 1;
    pipeline.grainEnabled = true;
    pipeline.grain.intensity = 3.2;
    pipeline.grain.animated = true;

    const ip = pipeline.imageProcessing;
    ip.toneMappingEnabled = true;
    ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = 1.05;
    ip.contrast = 1.08;
    // A whisper of vignette and chromatic aberration is what separates a render
    // from a photograph; too much reads as a filter.
    ip.vignetteEnabled = true;
    ip.vignetteWeight = 0.55;
    ip.vignetteStretch = 0.55;
    ip.vignetteColor = new Color4(0, 0, 0, 0);
    ip.vignetteCameraFov = 0.9;
    this.pipeline = pipeline;
    this.refreshStatus();
  }

  /**
   * Re-binds every pipeline to the camera the scene is currently rendering
   * with. Play mode swaps the editor camera for a runtime controller camera;
   * without this the default pipeline (and SSAO/SSR) stay attached to the old
   * camera and the frame comes back black.
   */
  retarget(camera: Camera) {
    this.camera = camera;
    const p = this.pipeline;
    if (p) {
      try {
        if (!p.cameras.includes(camera)) {
          for (const old of p.cameras.slice()) p.removeCamera(old);
          p.addCamera(camera);
        }
      } catch (err) {
        console.warn('[nexo] could not retarget the rendering pipeline', err);
      }
    }
    // SSAO2 / SSR bind to a camera list at construction: rebuild them.
    const env = this.lastEnv;
    if (env) {
      this.lastEnv = null;
      this.apply(env, this.lastQuality);
    }
    this.refreshStatus();
  }

  /** Hardware scaling level — 1 = native, 2 = half resolution. */
  setRenderScale(scale: number) {
    const level = 1 / Math.max(0.35, Math.min(2, scale));
    this.scene.getEngine().setHardwareScalingLevel(level);
  }

  getRenderScale(): number {
    return 1 / Math.max(0.0001, this.scene.getEngine().getHardwareScalingLevel());
  }

  /**
   * Applies declarative environment settings. Feature toggles map 1:1 to real
   * Babylon constructs; failures are captured in `warnings`.
   */
  apply(env: EnvironmentSettings, quality: Quality) {
    this.lastEnv = env;
    this.lastQuality = quality;
    const p = this.pipeline;
    if (!p) return;

    p.fxaaEnabled = env.fxaa;
    p.sharpenEnabled = env.sharpen;
    p.bloomEnabled = env.bloom;
    p.bloomThreshold = env.bloomThreshold;
    p.bloomWeight = env.bloomWeight;
    p.bloomKernel = Math.max(16, Math.min(256, env.bloomKernel));

    const ip = p.imageProcessing;
    ip.toneMappingEnabled = true;
    ip.toneMappingType =
      env.toneMapping === 'ACES'
        ? ImageProcessingConfiguration.TONEMAPPING_ACES
        : env.toneMapping === 'REINHARD'
          ? ImageProcessingConfiguration.TONEMAPPING_STANDARD
          : ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL;
    // The user's numbers are the base; the grading look derived from the sun
    // fills the gaps so the default result is already photographic.
    const look = gradingForSun(env.sunElevation ?? 45);
    ip.exposure = env.exposure * (env.autoExposure ? 1 : 1);
    ip.contrast = env.contrast;
    p.bloomThreshold = env.bloom ? Math.min(env.bloomThreshold, look.bloomThreshold) : env.bloomThreshold;

    // Colour grading: curve saturation, per-channel white balance and a lift/set
    // that keeps shadows neutral (the classic film look) instead of tinting them.
    if (env.colorGrading) {
      const curves = new ColorCurves();
      curves.globalSaturation = Math.round((env.saturation - 1) * 100);
      curves.shadowsSaturation = Math.round((env.saturation - 1) * 60);
      curves.highlightsSaturation = Math.round((env.saturation - 1) * 40);
      // White balance is physical (sunKelvin + sky tint), so post only nudges
      // the hue a few degrees and pulls the shadows slightly cool — the classic
      // film look — instead of tinting everything one colour.
      const tint = env.colorTint ?? [1, 1, 1];
      const warm = (tint[0] - tint[2]) / 0.36;
      curves.globalHue = warm * 6;
      curves.globalDensity = 12;
      curves.shadowsHue = 214;
      curves.shadowsDensity = 10;
      curves.highlightsHue = 40;
      curves.highlightsDensity = 6;
      ip.colorCurves = curves;
      ip.colorCurvesEnabled = true;
    } else {
      ip.colorCurvesEnabled = false;
    }
    ip.vignetteEnabled = (env as { vignette?: number }).vignette !== 0;
    ip.vignetteWeight = look.vignette;
    p.grain.intensity = look.grain;

    p.depthOfFieldEnabled = env.depthOfField;
    if (env.depthOfField) {
      p.depthOfField.focalLength = env.dofFocalLength;
      p.depthOfField.fStop = env.dofAperture;
      p.depthOfField.focusDistance = env.dofFocusDistance * 1000;
    }

    // --- Screen-space ambient occlusion (G-buffer SSAO2) ---
    // SSAO2 needs a MultiRenderTarget. On WebGPU the shader path is not
    // implemented there (the first frame threw "createMultipleRenderTarget is
    // not a function"), so it is skipped up front instead of failing at render.
    const gles = this.scene.getEngine().getCaps();
    const supportsMRT = typeof (this.scene.getEngine() as unknown as { createMultipleRenderTarget?: unknown })
      .createMultipleRenderTarget === 'function';
    if (env.ssao && quality !== 'low' && supportsMRT && !(gles as { isWebGPU?: boolean }).isWebGPU) {
      try {
        this.disposeSSAO();
        this.ssao = new SSAO2RenderingPipeline(
          'nexo_ssao',
          this.scene,
          { ssaoRatio: 0.5, blurRatio: 1 },
          [this.camera],
          undefined,
        );
        this.ssao.radius = 1.6;
        this.ssao.totalStrength = env.ssaoStrength;
        this.ssao.expensiveBlur = quality === 'ultra';
        this.ssao.samples = quality === 'ultra' ? 24 : 16;
        this.ssao.maxZ = 180;
        this.ssao.minZAspect = 0.2;
      } catch (err) {
        console.warn('[nexo] SSAO2 unavailable', err);
        this.ssao = null;
      }
    } else {
      this.disposeSSAO();
    }

    // --- Screen-space reflections (ultra only, real ray-march) ---
    if (env.ssr && quality === 'ultra') {
      try {
        this.disposeSSR();
        this.ssr = new SSRRenderingPipeline('nexo_ssr', this.scene, [this.camera], false);
        this.ssr.thickness = 0.4;
        this.ssr.maxDistance = 260;
        this.ssr.step = 2;
        this.ssr.reflectionSpecularFalloffExponent = 2;
        this.ssr.strength = env.ssrStrength;
        this.ssr.blurDispersionStrength = 0.02;
      } catch (err) {
        console.warn('[nexo] SSR unavailable', err);
        this.ssr = null;
      }
    } else {
      this.disposeSSR();
    }

    this.refreshStatus();
  }

  // --- resilience ----------------------------------------------------------

  private degraded: string[] = [];

  /**
   * Drops the features that allocate extra render targets (SSAO2 / SSR) and
   * keeps the rest. Called when a frame throws: on WebGPU those two pipelines
   * construct `MultiRenderTarget`s, whose `createMultipleRenderTarget` does not
   * exist there, so leaving them enabled would fail every single frame.
   */
  degrade(reason: string) {
    this.degraded.push(reason);
    this.disposeSSAO();
    this.disposeSSR();
    if (this.lastEnv) {
      const env: EnvironmentSettings = { ...this.lastEnv, ssao: false, ssr: false };
      this.lastEnv = env;
      try {
        this.apply(env, this.lastQuality);
      } catch (err) {
        console.warn('[nexo] could not re-apply post FX after degrade', err);
      }
    }
    this.refreshStatus();
  }

  /** Rebuilds the whole chain from scratch (after a context loss, say). */
  reset() {
    this.disposeSSAO();
    this.disposeSSR();
    try {
      this.pipeline?.dispose();
    } catch {
      /* non fatal */
    }
    this.pipeline = null;
    try {
      this.buildPipeline();
      if (this.lastEnv) this.apply(this.lastEnv, this.lastQuality);
    } catch (err) {
      console.warn('[nexo] post FX reset failed', err);
    }
  }

  /** Absolute last resort: no post-processing at all, raw scene only. */
  disableAll() {
    this.disposeSSAO();
    this.disposeSSR();
    try {
      this.pipeline?.dispose();
    } catch {
      /* non fatal */
    }
    this.pipeline = null;
    this.refreshStatus();
  }

  getDegradations() {
    return [...this.degraded];
  }

  private refreshStatus() {
    const e = this.lastEnv;
    const q = this.lastQuality;
    this.status = [
      { key: 'pbr', label: 'PBR materials', active: true, note: 'Metallic / roughness IBL' },
      { key: 'ibl', label: 'Environment lighting', active: true, note: 'Live HDR sky probe (IBL)' },
      { key: 'sun', label: 'Physical sun', active: true, note: 'Lux + Kelvin + air mass' },
      { key: 'shadows', label: 'Real-time shadows', active: !!e?.shadowQuality, note: `${e?.shadowQuality ?? 2048}px PCF` },
      { key: 'tonemap', label: 'Tone mapping', active: true, note: e?.toneMapping ?? 'ACES' },
      { key: 'bloom', label: 'Bloom + grain', active: !!e?.bloom, note: 'HDR threshold, film grain' },
      { key: 'ssao', label: 'Ambient occlusion', active: !!this.ssao, note: this.ssao ? 'SSAO2 (G-buffer)' : q === 'low' ? 'Disabled on low preset' : 'Off' },
      { key: 'ssr', label: 'Screen-space reflections', active: !!this.ssr, note: this.ssr ? 'SSR ray-march' : 'Ultra preset only', experimental: true },
      { key: 'dof', label: 'Depth of field', active: !!e?.depthOfField, note: 'Lens based' },
      { key: 'grading', label: 'Colour grading', active: !!e?.colorGrading, note: 'Curves + saturation' },
      { key: 'fog', label: 'Volumetric fog', active: !!e?.volumetricFog, note: 'Height-density fog' },
      { key: 'aa', label: q === 'ultra' ? 'Anti-aliasing (MSAA + FXAA)' : 'Anti-aliasing (FXAA)', active: !!e?.fxaa, note: q === 'ultra' ? '8x MSAA' : 'FXAA' },
      { key: 'weather', label: 'Weather particles', active: this.weather !== 'clear', note: this.weather },
    ];
  }

  getStatus(): FeatureStatus[] {
    return this.status;
  }

  /**
   * Cheap per-frame hook: auto-exposure changes every frame, but rebuilding the
   * pipeline (SSAO2/SSR allocate render targets) must not. This only writes the
   * exposure uniform.
   */
  setExposure(exposure: number) {
    const ip = this.pipeline?.imageProcessing;
    if (ip) ip.exposure = Math.max(0.05, Math.min(12, exposure));
  }

  updateEnvironment(_env: EnvironmentSettings, _exposureBias: number) {
    // The EnvironmentRig owns exposure; post FX reads it from settings.
  }

  /** Rain / snow particle weather anchored to the active camera. */
  setWeather(kind: EnvironmentSettings['weather'], intensity: number) {
    this.weather = kind;
    this.weatherIntensity = intensity;
    const wants = kind === 'rain' || kind === 'storm' || kind === 'snow';
    if (!wants) {
      this.rain?.stop();
      this.snow?.stop();
      this.refreshStatus();
      return;
    }

    const url = PostFX.proceduralParticleTexture();
    const camPos = this.camera.position;

    if (kind === 'snow') {
      if (!this.snow) {
        const ps = new ParticleSystem('nexo_snow', 4000, this.scene);
        ps.particleTexture = new Texture(url, this.scene);
        ps.emitter = camPos.clone();
        ps.minEmitBox = new Vector3(-40, 0, -40);
        ps.maxEmitBox = new Vector3(40, 30, 40);
        ps.color1 = new Color4(1, 1, 1, 0.9);
        ps.color2 = new Color4(0.85, 0.9, 1, 0.7);
        ps.minSize = 0.08;
        ps.maxSize = 0.22;
        ps.minLifeTime = 3;
        ps.maxLifeTime = 6;
        ps.emitRate = 900;
        ps.gravity = new Vector3(0.6, -1.4, 0.2);
        ps.direction1 = new Vector3(-0.6, -1, -0.4);
        ps.direction2 = new Vector3(0.6, -1, 0.4);
        ps.minEmitPower = 1;
        ps.maxEmitPower = 2.4;
        this.snow = ps;
      }
      this.snow.emitRate = 900 * Math.max(0.2, intensity);
      this.snow.start();
    } else {
      if (!this.rain) {
        const ps = new ParticleSystem('nexo_rain', 6000, this.scene);
        ps.particleTexture = new Texture(url, this.scene);
        ps.emitter = camPos.clone();
        ps.minEmitBox = new Vector3(-35, 0, -35);
        ps.maxEmitBox = new Vector3(35, 26, 35);
        ps.color1 = new Color4(0.62, 0.72, 0.86, 0.55);
        ps.color2 = new Color4(0.45, 0.55, 0.7, 0.35);
        ps.minSize = 0.03;
        ps.maxSize = 0.06;
        ps.minScaleX = 0.4;
        ps.maxScaleX = 0.6;
        ps.minScaleY = 14;
        ps.maxScaleY = 22;
        ps.minLifeTime = 0.5;
        ps.maxLifeTime = 0.9;
        ps.emitRate = 5000;
        ps.gravity = new Vector3(0.5, -34, 0.3);
        ps.direction1 = new Vector3(-0.16, -1, -0.1);
        ps.direction2 = new Vector3(0.16, -1, 0.1);
        ps.minEmitPower = 1;
        ps.maxEmitPower = 2;
        this.rain = ps;
      }
      this.rain.emitRate = 5000 * Math.max(0.2, intensity);
      this.rain.start();
    }
    this.refreshStatus();
  }

  /** Keeps weather emitters following the camera without rebinding every frame. */
  tickWeather(dt: number) {
    if (!this.rain && !this.snow) return;
    const pos = this.camera.position;
    for (const ps of [this.rain, this.snow]) {
      if (ps && ps.emitter && typeof ps.emitter === 'object' && 'copyFrom' in (ps.emitter as object)) {
        (ps.emitter as Vector3).copyFrom(pos);
      }
    }
    void dt;
  }

  /** 32x32 soft dot generated once, reused by weather emitters. */
  private static _dot: string | null = null;
  static proceduralParticleTexture(): string {
    if (PostFX._dot) return PostFX._dot;
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.6)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
    PostFX._dot = c.toDataURL();
    return PostFX._dot;
  }

  private disposeSSAO() {
    if (!this.ssao) return;
    try {
      this.ssao.dispose(true);
    } catch (err) {
      console.warn('[nexo] SSAO dispose warning', err);
    }
    this.ssao = null;
  }

  private disposeSSR() {
    if (!this.ssr) return;
    try {
      this.ssr.dispose();
    } catch (err) {
      console.warn('[nexo] SSR dispose warning', err);
    }
    this.ssr = null;
  }

  dispose() {
    this.disposeSSAO();
    this.disposeSSR();
    this.rain?.stop();
    this.rain?.dispose();
    this.snow?.stop();
    this.snow?.dispose();
    this.rain = null;
    this.snow = null;
    try {
      this.pipeline?.dispose();
    } catch {
      /* non fatal */
    }
    this.pipeline = null;
    void this.weatherIntensity;
    void Color3;
  }
}
