import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Scene } from '@babylonjs/core/scene';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { Emitter } from './events';
import { SceneSync } from './SceneSync';
import { PostFX } from './PostFX';
import { EnvironmentRig } from './EnvironmentRig';
import { LightingRig } from './LightingRig';
import { PhysicsSystem } from './PhysicsSystem';
import { WaterSystem } from './WaterSystem';
import { AudioSystem } from './AudioSystem';
import { GameRuntime } from './GameRuntime';
import { GizmoController } from './GizmoController';
import { PerfMonitor } from './PerfMonitor';
import { EngineKernel } from './core/kernel';
import { AutoLodManager } from './optimise/autoLod';
import { ScientificSandbox } from './physics/sandbox';
import type { EngineSystem } from './core/kernel';
import { optimiseImportedModel } from './optimise/modelBudget';
import type { ModelBudgetReport } from './optimise/modelBudget';
import { probeCapabilities, QUALITY_PRESETS } from './capabilities';
import type { Capabilities } from './capabilities';
import type {
  ConsoleLevel,
  EditorTool,
  EnvironmentSettings,
  PerformanceSample,
  ProjectDocument,
  RendererSettings,
} from './types';

export interface EngineBootInfo {
  backend: 'webgpu' | 'webgl2';
  capabilities: Capabilities;
  warnings: string[];
  adapterInfo: string;
}

export interface EngineEvents {
  ready: EngineBootInfo;
  console: { level: ConsoleLevel; source: string; message: string };
  selection: string | null;
  perf: PerformanceSample;
  tool: EditorTool;
  objectsChanged: void;
  quality: { quality: RendererSettings['quality']; scale: number; reason: string };
  error: string;
  /** Fired when the render loop recovered from an error (auto-heal). */
  renderRecovered: { attempt: number; reason: string };
}

/**
 * Central engine facade.
 *
 * Owns the Babylon engine/scene, the editor camera, the gizmo controller and
 * every subsystem. React never talks to Babylon directly: it calls typed methods
 * here and subscribes to the emitter. That keeps the render hot path out of the
 * React tree entirely.
 */
/**
 * Lowest render scale adaptive quality is ever allowed to reach.
 *
 * Below ~80% the frame is visibly soft on a 1080p canvas, and "a heavy model
 * made the editor blurry" is a bug report we never want again. Cheaper effects
 * are dropped first; sharpness is the last thing to go.
 */
const ADAPTIVE_FLOOR = 0.8;

export class RenderingManager {
  readonly events = new Emitter<EngineEvents>();
  engine: AbstractEngine | null = null;
  scene: Scene | null = null;
  camera: ArcRotateCamera | null = null;
  sync!: SceneSync;
  postfx!: PostFX;
  environment!: EnvironmentRig;
  lighting!: LightingRig;
  physics!: PhysicsSystem;
  water!: WaterSystem;
  audio!: AudioSystem;
  runtime!: GameRuntime;
  gizmos!: GizmoController;
  perf!: PerfMonitor;
  settings!: ProjectDocument;
  capabilities: Capabilities | null = null;
  bootInfo: EngineBootInfo | null = null;

  private canvas: HTMLCanvasElement | null = null;
  private selectedId: string | null = null;
  private disposed = false;
  private renderSuspended = false;
  private adaptiveTimer = 0;
  private criticalFrames = 0;
  /** Runtime-only quality overrides applied by adaptive resolution. */
  private adaptiveOverrides: Partial<EnvironmentSettings> = {};
  private lastAdaptiveNote: string | null = null;
  private lowFpsFrames = 0;
  private highFpsFrames = 0;
  private currentScale = 1;
  private gridMesh: Mesh | null = null;
  private cameraGoal: { target: Vector3; radius: number; until: number } | null = null;

  /** Async factory — WebGPU first, graceful WebGL2 fallback. */
  static async boot(canvas: HTMLCanvasElement, doc: ProjectDocument): Promise<RenderingManager> {
    const mgr = new RenderingManager();
    await mgr.init(canvas, doc);
    return mgr;
  }

  private async init(canvas: HTMLCanvasElement, doc: ProjectDocument) {
    this.canvas = canvas;
    this.settings = doc;
    const warnings: string[] = [];
    const capabilities = await probeCapabilities();
    this.capabilities = capabilities;

    let backend: 'webgpu' | 'webgl2' = 'webgl2';
    let adapterInfo = capabilities.gpu.renderer;
    const wantWebGPU = doc.renderer.mode === 'webgpu' || (doc.renderer.mode === 'auto' && capabilities.webgpu);

    if (wantWebGPU && capabilities.webgpu) {
      try {
        const { WebGPUEngine } = await import('@babylonjs/core/Engines/webgpuEngine');
        const engine = new WebGPUEngine(canvas, {
          antialias: true,
          adaptToDeviceRatio: true,
          powerPreference: 'high-performance',
          stencil: true,
        });
        await engine.initAsync();
        this.engine = engine;
        backend = 'webgpu';
        adapterInfo = (engine as unknown as { description?: string }).description ?? capabilities.gpu.renderer;
      } catch (err) {
        warnings.push(`WebGPU start failed (${err instanceof Error ? err.message : String(err)}). Falling back to WebGL2.`);
      }
    }

    if (!this.engine) {
      if (!capabilities.webgl2) {
        throw new Error('This browser does not expose WebGL2 or WebGPU. Nexo Engine requires a WebGL2-capable browser.');
      }
      const { Engine } = await import('@babylonjs/core/Engines/engine');
      const engine = new Engine(canvas, true, {
        preserveDrawingBuffer: true,
        stencil: true,
        antialias: true,
        powerPreference: 'high-performance',
        adaptToDeviceRatio: true,
      });
      this.engine = engine;
      backend = 'webgl2';
    }

    const scene = new Scene(this.engine);
    scene.clearColor = new Color4(0.04, 0.045, 0.055, 1);
    scene.ambientColor.set(0.06, 0.065, 0.08);
    scene.skipPointerMovePicking = false;
    this.scene = scene;

    const camera = new ArcRotateCamera(
      'nexo_editor_camera',
      -Math.PI / 2.4,
      Math.PI / 3.4,
      16,
      new Vector3(...doc.editor.cameraTarget),
      scene,
    );
    camera.attachControl(canvas, true);
    camera.wheelDeltaPercentage = 0.03;
    camera.panningSensibility = 90;
    camera.lowerRadiusLimit = 0.5;
    camera.upperRadiusLimit = 600;
    camera.minZ = 0.05;
    camera.maxZ = 4000;
    camera.alpha = Math.atan2(
      doc.editor.cameraPosition[0] - doc.editor.cameraTarget[0],
      doc.editor.cameraPosition[2] - doc.editor.cameraTarget[2],
    );
    // ~1.32 rad: a low but comfortable eye line that keeps the horizon inside
    // the frame, so the sky and the sun shadows are visible together.
    camera.beta = 1.31;
    camera.radius = Math.max(
      2,
      Math.hypot(
        doc.editor.cameraPosition[0] - doc.editor.cameraTarget[0],
        doc.editor.cameraPosition[1] - doc.editor.cameraTarget[1],
        doc.editor.cameraPosition[2] - doc.editor.cameraTarget[2],
      ),
    );
    this.camera = camera;

    // Subsystems.
    this.lighting = new LightingRig(scene);
    this.sync = new SceneSync(this);
    this.postfx = new PostFX(scene, camera);
    this.environment = new EnvironmentRig(this);
    this.water = new WaterSystem(scene);
    this.physics = new PhysicsSystem(this);
    this.audio = new AudioSystem(scene);
    this.runtime = new GameRuntime(this, canvas);
    this.gizmos = new GizmoController(this);
    this.perf = new PerfMonitor(this.engine, scene, () => this.getStats());
    this.perf.onSample = (sample) => this.events.emit('perf', sample);
    // A new scene means every LOD chain is stale (this also runs on hot reload).
    this.autoLod?.dispose();
    this.autoLod = null;
    this.lodDirty = true;
    this.sandbox?.dispose();
    this.sandbox = null;

    // Startup quality: the document settings are clamped by device capability.
    this.applyQuality(doc.renderer.quality, 'startup');

    this.sync.sync(doc);
    this.environment.apply(doc.environment);
    this.gridMesh = this.sync.createEditorGrid(120);

    // Render loop.
    const engine = this.engine;
    let last = performance.now();
    let perfAccum = 0;
    // The render loop is registered against a canvas that may be detached while
    // the user works in the script/UI/shader tabs. Babylon would otherwise keep
    // a WebGL frame spinning for an invisible surface, burning battery and
    // blocking the compositor, so rendering is gated on viewport attachment.
    engine.runRenderLoop(() => this.renderFrame());

    // Watchdog: if the loop ever stops producing frames (a driver reset, a lost
    // WebGPU device, a render-target failure), restart it instead of leaving the
    // user with a permanently black viewport and "FPS --".
    this.watchdog = window.setInterval(() => this.checkLiveness(), 2500);

    // Pause rendering when the tab is hidden (background suspension).
    this.visibilityHandler = () => {
      const hidden = document.visibilityState === 'hidden';
      this.renderSuspended = hidden && this.settings.renderer.backgroundSuspension;
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);

    const resize = () => this.engine?.resize();
    window.addEventListener('resize', resize);
    this.resizeHandler = resize;

    this.bootInfo = {
      backend,
      capabilities,
      warnings,
      adapterInfo,
    };

    if (warnings.length) for (const w of warnings) this.log('warn', 'engine', w);
    this.log('info', 'engine', `Renderer ready · ${backend.toUpperCase()} · ${adapterInfo}`);
    this.events.emit('ready', this.bootInfo);
  }

  // --- render loop ---------------------------------------------------------

  /**
   * One frame of the editor.
   *
   * This **must never throw**: Babylon's `runRenderLoop` does not catch, so a
   * single escaping exception stops the loop permanently and the canvas goes
   * black for the rest of the session (the `FPS --` symptom). A real example:
   * SSAO2 builds a `MultiRenderTarget`, whose `createMultipleRenderTarget` does
   * not exist on the WebGPU engine — the first frame threw and nothing rendered
   * again. Rendering now degrades (the failing feature is disabled and logged)
   * instead of dying, and a watchdog restarts the loop if frames stop arriving.
   */
  private renderFrame() {
    if (this.disposed || !this.scene) return;
    // A hidden viewport does not need sixty frames a second. Before the user
    // opens another centre surface (an HTML game, the photo pipeline, a shader
    // graph) the canvas stays mounted and `offsetParent` goes null; rendering
    // it at full rate then starves whatever *is* on screen. On a 2 GB machine
    // that made an open HTML game crawl at 0.1 fps. So once the canvas has been
    // hidden for a couple of frames, only keep it alive: a keep-alive render
    // every ~500 ms (so the context, post-FX and IBL never go stale) and no
    // per-frame simulation, which is paused anyway.
    const attached = !!this.canvas?.isConnected && this.canvas.offsetParent !== null;
    if (!attached) {
      this.hiddenFrames++;
      if (performance.now() - (this.lastHiddenFrameAt || 0) > 500) {
        this.lastHiddenFrameAt = performance.now();
        this.frameId++; // the watchdog must not mistake this for a freeze
        try {
          this.scene.render();
        } catch {
          /* a hidden frame must never break the loop */
        }
      }
      return;
    }
    this.hiddenFrames = 0;
    this.frameId++;
    this.lastFrameAt = performance.now();
    try {
      this.stepFrame();
      this.renderFailures = 0;
    } catch (err) {
      this.handleFrameError(err);
    }
  }

  private stepFrame() {
    const scene = this.scene;
    if (!scene) return;
    const now = performance.now();
    const rawDt = (now - this.last) / 1000;
    const dt = Math.min(0.1, rawDt);
    this.last = now;

    // `offsetParent === null` catches both unmounted and CSS-hidden canvases.
    const attached = !!this.canvas?.isConnected && this.canvas.offsetParent !== null;
    if (!this.renderSuspended && attached) {
      // Skip long frames (tab was hidden, debugger paused): a 4 s delta would
      // teleport physics and animation.
      if (dt < 0.25) {
        this.runtime.setDt(dt);
        if (this.runtime.isRunning()) this.runtime.update(dt);
        // Registered systems run in declared phase order. The environment and the
        // water simulation are registered as kernel adapters at boot, so their
        // cost is measured and reported like everything else.
        this.bootKernel();
        this.kernel.step(dt);
        // Camera easing is clamped itself, so it is not a guardable step: If it
        // ever threw we would lose the camera but keep rendering, which hides
        // the failure. Let it surface instead.
        if (this.pendingFrame && performance.now() - this.pendingFrame.at < 8000) {
          const want = this.pendingFrame.id;
          this.pendingFrame = null;
          this.frameEntity(want);
        } else if (this.pendingFrame) {
          this.pendingFrame = null;
        }
        this.updateCameraGoal();
        this.guard('gizmos', () => this.gizmos.update());
      }
      scene.render();
    }

    this.perfAccum += Math.min(dt, 0.25);
    if (this.perfAccum > 0.25) {
      this.perfAccum = 0;
      this.guard('perf', () => this.perf.emit());
      if (attached) this.guard('adaptive', () => this.adaptQuality(dt));
    }
  }

  /**
   * Registers the engine's existing per-frame subsystems with the kernel.
   *
   * Each adapter delegates to the *existing* method, so behaviour is unchanged;
   * what is new is that the work is ordered, measured and independently
   * disable-able. Idempotent — `stepFrame` calls it every frame by design, which
   * costs a Map lookup and keeps boot paths that never called `boot()` working.
   */
  private bootKernel(): void {
    if (this.kernelBooted) return;
    this.kernelBooted = true;
    const add = (system: EngineSystem) => this.kernel.register(system);

    add({
      id: 'environment',
      label: 'Environment & lighting',
      phase: 'simulate',
      priority: 10,
      budgetMs: 6,
      update: ({ dt }) => this.environment.update(dt),
    });
    add({
      id: 'water',
      label: 'Water simulation',
      phase: 'simulate',
      priority: 20,
      budgetMs: 4,
      update: ({ dt }) => this.updateWater(dt),
    });
    add({
      id: 'runtime',
      label: 'Game runtime',
      phase: 'simulate',
      priority: 5,
      budgetMs: 8,
      update: ({ dt }) => {
        if (this.runtime.isRunning()) this.runtime.update(dt);
      },
    });
    add({
      id: 'lod',
      label: 'Auto LOD',
      phase: 'transform',
      priority: 10,
      budgetMs: 2,
      update: () => this.updateLod(),
    });
    add({
      id: 'sandbox',
      label: 'Scientific physics (fixed step)',
      phase: 'simulate',
      priority: 30,
      budgetMs: 6,
      // The kernel hands each system the clamped frame delta, so the sandbox gets the
      // same dt everything else sees — it never reads the wall clock itself.
      update: ({ dt }) => {
        if (this.sandbox?.isRunning()) this.sandbox.update(dt);
      },
    });
    // Gizmos and the camera ease are view-dependent: they run after simulation.
    add({
      id: 'gizmos',
      label: 'Gizmos',
      phase: 'camera',
      priority: 10,
      budgetMs: 3,
      update: () => this.gizmos.update(),
    });
    add({
      id: 'camera',
      label: 'Camera ease',
      phase: 'camera',
      priority: 5,
      budgetMs: 2,
      update: () => this.updateCameraGoal(),
    });
    this.kernel.setQuality(this.settings?.renderer?.quality ?? 'medium');
  }

  /**
   * Per-frame LOD step. Building is deferred to the first frame where the chains
   * are needed so a scene load is not blocked; after that it is one distance check
   * per managed mesh and a geometry swap only when a threshold is crossed.
   */
  private updateLod(): void {
    const lod = this.getLod();
    const camera = this.scene?.activeCamera;
    if (!lod || !camera) return;
    if (this.lodDirty) {
      this.lodDirty = false;
      lod.buildAll();
    }
    lod.update(camera.globalPosition);
  }

  /** Runs a subsystem step; a repeat offender is logged once, not every frame. */
  private guard(key: string, fn: () => void) {
    if (this.disabledSteps.has(key)) return;
    try {
      fn();
    } catch (err) {
      this.disableStep(key, err);
    }
  }

  private disableStep(key: string, err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    this.disabledSteps.add(key);
    this.log('warn', 'engine', `Disabled "${key}" after an error so the viewport keeps rendering: ${message}`);
    console.warn(`[nexo] step "${key}" disabled:`, err);
  }

  /**
   * Escalating recovery. The first failures just drop the expensive optional
   * features (which is what usually broke); if frames are still failing we
   * rebuild the post-processing chain, and if the loop itself stopped we
   * restart Babylon's render loop.
   */
  private handleFrameError(err: unknown) {
    this.renderFailures++;
    const message = err instanceof Error ? err.message : String(err);
    if (this.renderFailures === 1 || this.renderFailures % 20 === 0) {
      this.log('error', 'engine', `Frame error (attempt ${this.renderFailures}): ${message}`);
      console.error('[nexo] frame error', err);
    }
    if (this.renderFailures === 1) {
      // SSAO2 / SSR allocate extra render targets and are the usual culprits on
      // WebGPU; turn them off and tell the user the look was simplified.
      this.lastLookKey = '';
      this.postfx.degrade(`frame error: ${message}`);
      this.events.emit('renderRecovered', { attempt: this.renderFailures, reason: message });
    } else if (this.renderFailures === 4) {
      this.guard('postfx-rebuild', () => this.postfx.reset());
    } else if (this.renderFailures > 8) {
      // Last resort: render the raw scene with no post-processing at all.
      this.guard('minimal', () => this.postfx.disableAll());
    }
  }

  /** Restarts the render loop when frames stop arriving. */
  private checkLiveness() {
    if (this.disposed || !this.engine || !this.scene) return;
    const attached = !!this.canvas?.isConnected && this.canvas.offsetParent !== null;
    if (!attached || this.renderSuspended) return;
    const stale = performance.now() - (this.lastFrameAt || 0);
    if (stale < 6000) return;
    // A slow frame is not a dead loop. Software renderers (SwiftShader) and a
    // 2000-draw-call scene can legitimately take several seconds per frame, and
    // restarting the loop for that made things worse. Only restart when the
    // watchdog has seen *no* progress across two consecutive checks, i.e. the
    // frame counter itself is frozen.
    const advanced = this.frameId !== this.lastWatchdogFrameId;
    this.lastWatchdogFrameId = this.frameId;
    if (advanced) {
      this.stalledChecks = 0;
      return;
    }
    this.stalledChecks++;
    if (this.stalledChecks < 2) return;
    this.stalledChecks = 0;
    this.recoverLoop(`frame counter frozen for ${Math.round(stale)} ms`);
  }

  /** Public so the host (or QA) can force a recovery. */
  recoverLoop(reason: string) {
    if (this.disposed || !this.engine) return;
    this.loopRestarts++;
    this.log('warn', 'engine', `Restarting the render loop (${reason}).`);
    try {
      this.engine.stopRenderLoop();
    } catch {
      /* the loop may already be gone */
    }
    this.postfx.degrade(reason);
    this.lastFrameAt = performance.now();
    this.last = performance.now();
    try {
      this.engine.runRenderLoop(() => this.renderFrame());
      this.events.emit('renderRecovered', { attempt: this.loopRestarts, reason });
    } catch (err) {
      this.log('error', 'engine', `Could not restart the render loop: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // --- render-loop state ---------------------------------------------------

  private frameId = 0;
  private lastFrameAt = 0;
  /** Consecutive frames the canvas has been hidden (cheap throttling). */
  private hiddenFrames = 0;
  private lastHiddenFrameAt = 0;
  private last = performance.now();
  private perfAccum = 0;
  private renderFailures = 0;
  /**
   * The system registry. Existing subsystems keep their own fields (so no feature
   * moves or breaks), and the ones that need ordering are registered here as
   * thin adapters. `stepFrame` runs the kernel; anything added later — streaming,
   * NPC simulation, vehicles — registers instead of growing this method.
   */
  readonly kernel = new EngineKernel();

  /**
   * Automatic LOD. Built lazily on first use because it needs the scene; chains are
   * generated once per eligible mesh, never per frame.
   */
  private autoLod: AutoLodManager | null = null;
  private lodDirty = true;

  /**
   * Scientific physics sandbox. Lazily created because it needs the scene; it owns a
   * PhysicsWorld on a fixed 1/120 s clock and only *reads* transforms into meshes.
   */
  private sandbox: ScientificSandbox | null = null;

  /** The physics sandbox for this scene, created on first use. */
  getSandbox(): ScientificSandbox | null {
    if (!this.scene) return null;
    if (!this.sandbox) this.sandbox = new ScientificSandbox(this, this.scene);
    return this.sandbox;
  }

  /** Auto-LOD manager for the current scene (created on demand). */
  getLod(): AutoLodManager | null {
    if (!this.scene) return null;
    if (!this.autoLod) this.autoLod = new AutoLodManager(this.scene, { minTriangles: 400 });
    return this.autoLod;
  }

  /**
   * Marks every mesh as needing an LOD chain again — call after an import, a
   * scene load, or a mesh edit that changed geometry.
   */
  markLodDirty(): void {
    this.lodDirty = true;
  }

  /** Profiler/inspector accessor: what auto-LOD is doing right now. */
  getLodReport(): { meshes: number; sourceTriangles: number; currentTriangles: number; savedTriangles: number; switches: number; buildMs: number; meshes_detail: Array<{ name: string; level: number; levels: number; triangles: number; current: number }> } | null {
    const lod = this.autoLod;
    if (!lod) return null;
    const stats = lod.sample();
    return { ...stats, meshes_detail: lod.describe() };
  }
  private kernelBooted = false;
  private loopRestarts = 0;
  private disabledSteps = new Set<string>();
  private watchdog: number | null = null;
  private lastWatchdogFrameId = 0;
  /** Entity that was asked to be framed before its mesh existed. */
  private pendingFrame: { id: string; at: number } | null = null;
  private stalledChecks = 0;
  private lastLookKey = '';

  /** Convenience non-null accessors used by subsystem modules. */
  get sceneOrThrow(): Scene {
    if (!this.scene) throw new Error('Engine scene is not initialised');
    return this.scene;
  }

  private visibilityHandler: (() => void) | null = null;
  private resizeHandler: (() => void) | null = null;

  // --- logging -------------------------------------------------------------

  private logBuffer: { level: ConsoleLevel; source: string; message: string; at: number }[] = [];
  log(level: ConsoleLevel, source: string, message: string) {
    this.logBuffer.push({ level, source, message, at: Date.now() });
    if (this.logBuffer.length > 400) this.logBuffer.shift();
    this.events.emit('console', { level, source, message });
  }

  getLogBuffer() {
    return this.logBuffer;
  }

  // --- document sync -------------------------------------------------------

  /** Applies a document change. `full` rebuilds meshes; otherwise transforms only. */
  applyDocument(doc: ProjectDocument, options: { full?: boolean } = {}) {
    this.settings = doc;
    if (options.full) {
      this.sync.sync(doc);
    } else {
      this.sync.sync(doc);
    }
    this.postfx.apply(doc.environment, doc.renderer.quality);
    this.environment.apply(doc.environment);
    this.physics.applySettings(doc.physics);
  }

  syncTransforms(doc: ProjectDocument) {
    this.settings = doc;
    this.sync.syncTransforms(doc);
  }

  // --- selection + gizmos --------------------------------------------------

  select(id: string | null) {
    this.selectedId = id;
    this.gizmos.setSelection(id ? this.sync.getMesh(id) ?? null : null, id);
    this.events.emit('selection', id);
  }

  getSelection() {
    return this.selectedId;
  }

  setTool(tool: EditorTool) {
    this.gizmos.setTool(tool);
    this.events.emit('tool', tool);
  }

  getTool() {
    return this.gizmos.getTool();
  }

  setTransformMode(mode: 'world' | 'local') {
    this.gizmos.setSpace(mode);
  }

  /** Applies the currently dragged gizmo transform into the document. */
  commitGizmoTransform() {
    return this.gizmos.commit();
  }

  // --- quality / memory ----------------------------------------------------

  applyQuality(quality: RendererSettings['quality'], reason: string) {
    // A preset change is an explicit decision: throw away whatever adaptive
    // quality had switched off and start from the document again.
    this.clearAdaptiveOverrides();
    // Registered systems (streaming, NPC simulation, physics…) shed or add work
    // here — this is the single place a LOW/MEDIUM/ULTRA switch reaches them.
    this.kernel.setQuality(quality);
    const preset = QUALITY_PRESETS[quality];
    const env = this.settings.environment;
    const renderer = this.settings.renderer;

    // Quality preset drives the render settings, but the user's explicit
    // per-feature switches remain authoritative where they are cheaper.
    this.currentScale = Math.max(0.35, Math.min(1.5, preset.resolutionScale * renderer.resolutionScale));
    this.postfx.setRenderScale(this.currentScale);
    this.water?.setQuality(quality);

    const effective = {
      ...env,
      bloom: env.bloom && preset.bloom,
      ssao: env.ssao && preset.ssao,
      ssr: env.ssr && preset.ssr,
      volumetricFog: env.volumetricFog && preset.volumetricFog,
      shadowQuality: preset.shadowMapSize,
    };
    this.postfx.apply(effective, quality);

    this.scene?.meshes.forEach((m) => {
      const mat = m.material;
      if (mat instanceof PBRMaterial) {
        mat.environmentIntensity = quality === 'low' ? 0.7 : 1;
      }
    });

    this.lighting.setShadowQuality(
      !preset.shadows ? 'off'
      : quality === 'medium' ? 'medium'
      : quality === 'high' ? 'high'
      : 'ultra',
    );
    // Shadow map resolution follows the preset (512 → 4096) instead of a fixed
    // 2048 map, which is what makes the quality switch observable.
    if (preset.shadows) this.lighting.createSunShadows(preset.shadowMapSize);
    this.lighting.sun.shadowEnabled = preset.shadows;

    this.sync.allMeshes().forEach((m) => {
      m.alwaysSelectAsActiveMesh = !renderer.frustumCulling;
    });

    this.events.emit('quality', { quality, scale: this.currentScale, reason });
  }

  /**
   * Sets the render scale.
   *
   * `keepSharp` is the default: 35% (the old floor) is a postage stamp, and the
   * user asked for "high quality, real" — so anything automatic stops at
   * `ADAPTIVE_FLOOR`. An explicit call from the settings slider may still go
   * below it, because that is the user choosing.
   */
  setRenderScale(scale: number, keepSharp = true) {
    const floor = keepSharp ? ADAPTIVE_FLOOR : 0.35;
    this.currentScale = Math.max(floor, Math.min(1.5, scale));
    this.postfx.setRenderScale(this.currentScale);
    this.worldMatrixCacheClear();
  }

  /** Frozen matrices must be re-frozen after a resolution/preset change. */
  private worldMatrixCacheClear() {
    if (!this.scene) return;
    for (const mesh of this.scene.meshes) {
      try {
        mesh.unfreezeWorldMatrix?.();
        mesh.computeWorldMatrix(true);
        mesh.freezeWorldMatrix?.();
      } catch {
        /* a single mesh must not break a quality change */
      }
    }
  }

  /**
   * Turns one expensive effect off *at runtime*, without touching the project
   * document. Adaptive quality must never rewrite what the user authored (that
   * would also push an undo entry every few seconds); it piggybacks on the
   * document's settings as an override layer that a fresh `applyQuality` or a
   * project load clears.
   */
  private updateEnvironment(patch: Partial<EnvironmentSettings>) {
    this.adaptiveOverrides = { ...this.adaptiveOverrides, ...patch };
    const env = { ...this.settings.environment, ...this.adaptiveOverrides };
    this.postfx.apply(env, this.settings.renderer.quality);
    if ('volumetricFog' in patch) this.scene && (this.scene.fogMode = env.volumetricFog ? 3 : 0);
  }

  /** Clears any runtime quality overrides (called on preset change / project load). */
  clearAdaptiveOverrides() {
    this.adaptiveOverrides = {};
    this.lastAdaptiveNote = null;
  }

  /** What adaptive quality last gave up — surfaced in the HUD and in QA. */
  getAdaptiveNote(): string | null {
    return this.lastAdaptiveNote;
  }

  /**
   * Adaptive graphics.
   *
   * Rule of the house: **a heavy model must never make the picture blurry.**
   * Resolution is the one thing the user perceives first and the one thing this
   * manager used to sacrifice first — a 200k-triangle upload would walk the
   * render scale down to 0.5 and then step the whole preset down, so the editor
   * went soft *and* still ran slowly. So adaptive now works in this order:
   *
   *   1. cheap effects go first (bloom → SSAO → volumetric fog → SSR),
   *   2. the shadow map gets smaller,
   *   3. and only when every one of those is already off does it touch the
   *      render scale — and then it stops at `ADAPTIVE_FLOOR`, never below.
   *
   * Adaptive resolution is additionally skipped entirely while
   * `settings.renderer.dynamicResolution` is off, and the preset is never
   * stepped down behind the user's back (they picked the quality; the HUD
   * reports the pressure instead).
   */
  private adaptQuality(dt: number) {
    const settings = this.settings.renderer;
    const fps = this.perf.getFps();
    if (fps <= 0) return;

    // Pressure counters: how long we have been under target.
    if (fps < settings.targetFps * 0.6) this.criticalFrames++;
    else this.criticalFrames = Math.max(0, this.criticalFrames - 2);

    if (this.criticalFrames > 45) {
      this.criticalFrames = 0;
      const expensive = this.cheapestCut();
      if (expensive) {
        this.events.emit('quality', { quality: settings.quality, scale: this.currentScale, reason: `adaptive: ${expensive.label} relaxed to protect frame rate` });
        expensive.apply();
        return; // one change per window — never a cascade in a single frame
      }
    }

    if (!settings.dynamicResolution) return;
    this.adaptiveTimer += dt;
    if (fps < settings.targetFps * 0.82) this.lowFpsFrames++;
    else this.lowFpsFrames = Math.max(0, this.lowFpsFrames - 1);
    if (fps > settings.targetFps * 0.97) this.highFpsFrames++;
    else this.highFpsFrames = 0;

    // Floor of 0.8: below that the frame visibly softens, which is exactly the
    // "heavy model → blurry editor" complaint. Extra cost is paid by effects
    // (above) and by the optimiser in the import path, not by sharpness.
    if (this.lowFpsFrames > 24 && this.currentScale > ADAPTIVE_FLOOR + 1e-3) {
      this.lowFpsFrames = 0;
      this.setRenderScale(Math.max(ADAPTIVE_FLOOR, this.currentScale - 0.05));
      this.events.emit('quality', { quality: settings.quality, scale: this.currentScale, reason: 'adaptive: slight resolution headroom' });
    } else if (this.highFpsFrames > 90 && this.currentScale < settings.resolutionScale) {
      this.highFpsFrames = 0;
      this.setRenderScale(Math.min(settings.resolutionScale, this.currentScale + 0.05));
      this.events.emit('quality', { quality: settings.quality, scale: this.currentScale, reason: 'adaptive: headroom detected' });
    }
  }

  /**
   * The next most expensive thing that is still switched on, or null when the
   * scene is already at its cheapest — the signal that resolution is the only
   * knob left. Quality of *image* is preserved as long as possible; cost is
   * removed from the effects that hide behind geometry.
   */
  private cheapestCut(): { label: string; apply: () => void } | null {
    const settings = this.settings.renderer;
    const env = this.settings.environment;
    if (env.ssr) return { label: 'screen-space reflections', apply: () => this.updateEnvironment({ ssr: false }) };
    if (env.volumetricFog) return { label: 'volumetric fog', apply: () => this.updateEnvironment({ volumetricFog: false }) };
    if (env.ssao) return { label: 'ambient occlusion', apply: () => this.updateEnvironment({ ssao: false }) };
    const shadowSize = this.lighting.sun.shadowEnabled ? this.lighting.getSunShadowMapSize() : 0;
    if (shadowSize > 1024) return { label: 'shadow map', apply: () => this.lighting.createSunShadows(1024) };
    if (env.bloom) return { label: 'bloom', apply: () => this.updateEnvironment({ bloom: false }) };
    if (this.currentScale > ADAPTIVE_FLOOR + 1e-3) {
      return { label: 'resolution', apply: () => this.setRenderScale(Math.max(ADAPTIVE_FLOOR, this.currentScale - 0.05)) };
    }
    // Nothing left to give up that would not make the picture worse: report it
    // (the HUD and QA read `lastAdaptiveNote`) and leave the image alone.
    this.lastAdaptiveNote = `heavy scene · ${settings.quality} preset · ${Math.round(this.currentScale * 100)}% resolution kept`;
    return null;
  }

  /** Render-loop diagnostics surfaced in the HUD / QA. */
  getRenderHealth() {
    return {
      backend: this.bootInfo?.backend ?? null,
      frameId: this.frameId,
      failures: this.renderFailures,
      loopRestarts: this.loopRestarts,
      disabledSteps: [...this.disabledSteps],
      lastFrameAgoMs: Math.round(performance.now() - (this.lastFrameAt || 0)),
      running: !!this.engine,
    };
  }

  getStats() {
    const scene = this.scene;
    return {
      meshes: scene?.meshes.length ?? 0,
      drawCalls: scene?.getActiveMeshes().length ?? 0,
    };
  }

  // --- runtime -------------------------------------------------------------

  async play(mode?: 'firstPerson' | 'thirdPerson' | 'orbit') {
    const ok = await this.physics.init();
    if (!ok && this.physics.getStatus().status === 'failed') {
      this.log('warn', 'physics', 'Havok WASM unavailable — using kinematic fallback controller.');
    }
    this.runtime.start(this.settings.entities, mode);
    // Play mode renders through the runtime controller camera, so every
    // post-process must follow it (otherwise the frame stays black).
    const runtimeCam = this.runtime.activeCamera();
    if (runtimeCam) this.postfx.retarget(runtimeCam);
    this.suspendGizmos(true);
  }

  pause() {
    this.runtime.pause();
  }

  resume() {
    this.runtime.resume();
  }

  stop() {
    this.runtime.stop();
    if (this.camera) this.postfx.retarget(this.camera);
    this.suspendGizmos(false);
  }

  private suspendGizmos(suspended: boolean) {
    this.gizmos.setEnabled(!suspended);
    this.scene?.meshes.forEach((m) => {
      if (m.material instanceof PBRMaterial && m.name.startsWith('__nexo_gizmo')) {
        m.setEnabled(!suspended);
      }
    });
  }

  // --- water ---------------------------------------------------------------

  /**
   * Per-frame water work: advance ripples and run the buoyancy solver against
   * whatever Havok bodies currently exist. Cheap when there is no water.
   */
  private updateWater(dt: number) {
    if (!this.water) return;
    const plugin = this.physics.getStatus().status === 'ready';
    this.water.update(dt, plugin ? this.physics : null, this.settings.physics);
  }

  // --- picking -------------------------------------------------------------

  /** Screen pick that ignores gizmos, grid and the skybox. */
  pick(screenX: number, screenY: number): string | null {
    const scene = this.scene;
    if (!scene) return null;
    const pick = scene.pick(screenX, screenY, (mesh) => {
      if (!mesh.isPickable) return false;
      if (mesh.name.startsWith('__nexo_')) return false;
      return !!this.sync.entityIdForMesh(mesh);
    });
    if (pick?.hit && pick.pickedMesh) {
      return this.sync.entityIdForMesh(pick.pickedMesh);
    }
    return null;
  }

  /**
   * Screen point → world point, for "drop it exactly where I let go".
   *
   * Order of preference: a real mesh under the cursor, then the ground plane
   * (y = 0), then the water surface, then a point a fixed distance down the pick
   * ray. The result is what the caller puts the new object *at*; nothing here
   * frames or centres the camera, because centring is exactly the behaviour the
   * drop gesture must not have.
   *
   * `screenX/screenY` are canvas-relative CSS pixels. Returns null only when
   * there is no camera/scene at all.
   */
  worldPointFromScreen(screenX: number, screenY: number): Vector3 | null {
    const scene = this.scene;
    const camera = this.camera;
    if (!scene || !camera) return null;

    // 1. Whatever is actually under the pointer.
    const hit = scene.pick(screenX, screenY, (mesh) => {
      if (!mesh.isPickable) return false;
      if (mesh.name.startsWith('__nexo_')) return false;
      return mesh.isEnabled();
    });
    if (hit?.hit && hit.pickedPoint) return hit.pickedPoint.clone();

    // 2. An explicit ray / plane intersection on the stage floor.
    const ray = scene.createPickingRay(screenX, screenY, Matrix.Identity(), camera);
    const toPlane = (y: number) => {
      // ray.origin + t · ray.direction, t where y hits the plane.
      const dy = ray.direction.y;
      if (Math.abs(dy) < 1e-5) return null;
      const t = (y - ray.origin.y) / dy;
      if (t <= 0) return null;
      return ray.origin.add(ray.direction.scale(t));
    };
    const onGround = toPlane(0);
    if (onGround) return onGround;

    // 3. Looking at the sky: put it a comfortable distance ahead of the camera,
    //    on the same vertical height it would have had on the ground.
    const ahead = ray.origin.add(ray.direction.scale(Math.max(6, camera.radius * 0.6)));
    ahead.y = 0;
    return ahead;
  }

  /**
   * Frames the selected object.
   *
   * The camera eases to the new target instead of snapping, because a jump cut
   * makes it impossible to tell *what* moved. `instant` is used on boot and
   * when restoring a project.
   */
  frameSelection(instant = false) {
    if (!this.selectedId || !this.camera) return false;
    return this.frameEntity(this.selectedId, instant);
  }

  /**
   * Frames one entity in the viewport.
   *
   * Selecting an *empty* parent (a "Tree" node with no mesh of its own) used to
   * do nothing at all — `getMesh()` returned null and the camera never moved,
   * which is exactly how an AI-built tree can exist and still be invisible. So
   * this resolves the entity's renderable mesh, falls back to the union of its
   * descendants' bounds, and finally falls back to the entity transform.
   */
  frameEntity(id: string, instant = false) {
    const camera = this.camera;
    if (!camera) return false;
    this.selectedId = id;

    const mesh = this.sync.getMesh(id);
    let center: Vector3 | null = null;
    let extent = 1;

    if (mesh) {
      mesh.computeWorldMatrix(true);
      // Union the entity *and* every renderable descendant: a compound prop keeps
      // its other parts as siblings of the pivot, so the pivot's own hierarchy
      // bounds would frame just the trunk and centre the camera on it.
      const parts = this.sync.descendantMeshes(id);
      if (parts.length > 1) {
        const min = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
        const max = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
        for (const part of parts) {
          part.computeWorldMatrix(true);
          const box = part.getBoundingInfo().boundingBox;
          min.minimizeInPlace(box.minimumWorld);
          max.maximizeInPlace(box.maximumWorld);
        }
        center = min.add(max).scale(0.5);
        const size = max.subtract(min);
        extent = Math.max(size.x, size.y, size.z);
      } else {
        const bounds = mesh.getHierarchyBoundingVectors(true);
        center = bounds.min.add(bounds.max).scale(0.5);
        const size = bounds.max.subtract(bounds.min);
        extent = Math.max(size.x, size.y, size.z);
      }
    } else {
      // No mesh on this node: use every renderable descendant (the parts of a
      // model or the children of an empty parent).
      const parts = this.sync.descendantMeshes(id);
      if (parts.length) {
        const min = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
        const max = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
        for (const part of parts) {
          part.computeWorldMatrix(true);
          const b = part.getBoundingInfo().boundingBox;
          min.minimizeInPlace(b.minimumWorld);
          max.maximizeInPlace(b.maximumWorld);
        }
        if (Number.isFinite(min.x) && Number.isFinite(max.x)) {
          center = min.add(max).scale(0.5);
          const size = max.subtract(min);
          extent = Math.max(size.x, size.y, size.z);
        }
      }
      if (!center) {
        const entity = this.settings.entities.find((e) => e.id === id);
        // A freshly added entity has no Babylon mesh until the document sync has
        // run. Rather than flying the camera to a placeholder, remember the id
        // and frame it for real on the next frame that has geometry.
        if (!entity) return false;
        this.pendingFrame = { id, at: performance.now() };
        center = new Vector3(...entity.transform.position);
        extent = Math.max(entity.transform.scale[0], entity.transform.scale[1], entity.transform.scale[2]);
        const framed = this.applyFrame(center, extent, instant);
        return framed;
      }
    }

    // A real mesh exists now: the pending request (if any) is satisfied.
    if (this.pendingFrame?.id === id) this.pendingFrame = null;
    return this.applyFrame(center, extent, instant);
  }

  /** Applies a framing shot: snap when `instant`, otherwise ease over ~0.9 s. */
  private applyFrame(center: Vector3, extent: number, instant: boolean) {
    const camera = this.camera;
    if (!camera) return false;
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z)) return false;
    // Keep a little air around small objects so they are not framed at 1 cm.
    const radius = Math.max(2.2, Math.max(0.6, extent) * 2.1);

    if (instant) {
      camera.setTarget(center);
      camera.radius = radius;
      camera.alpha = -Math.PI / 2.4;
      camera.beta = Math.PI / 3.1;
      return true;
    }
    // The goal is a deadline, never refreshed, so a burst of AI adds ends with
    // one settled shot instead of a camera that keeps chasing.
    this.cameraGoal = { target: center, radius, until: performance.now() + 900 };
    return true;
  }

  /** Eases the camera toward the last framing request (called every frame). */
  private updateCameraGoal() {
    const goal = this.cameraGoal;
    const cam = this.camera;
    if (!goal || !cam) return;
    const k = 0.14;
    cam.target = Vector3.Lerp(cam.target, goal.target, k);
    cam.radius += (goal.radius - cam.radius) * k;
    // Snap when close enough so the easing does not drag on forever.
    if (Vector3.Distance(cam.target, goal.target) < 0.02 && Math.abs(cam.radius - goal.radius) < 0.05) {
      cam.setTarget(goal.target);
      cam.radius = goal.radius;
      this.cameraGoal = null;
    } else if (performance.now() > goal.until + 1200) {
      this.cameraGoal = null;
    }
  }

  focusObject(id: string) {
    return this.frameEntity(id, false);
  }

  // --- assets --------------------------------------------------------------

  /** Imports a GLTF/GLB/OBJ file into the scene, returning the root mesh. */
  async importModel(
    file: File,
    onProgress?: (p: number) => void,
  ): Promise<{ meshes: Mesh[]; name: string; optimised: ModelBudgetReport | null } | null> {
    if (!this.scene) return null;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? 'glb';
    const data = ext === 'glb' || ext === 'gltf' ? await file.arrayBuffer() : await file.text();
    const url = URL.createObjectURL(ext === 'obj' ? new Blob([data as string]) : new Blob([data as ArrayBuffer]));
    try {
      onProgress?.(0.2);
      const result = await SceneLoader.ImportMeshAsync('', url, '', this.scene, (ev) => {
        if (ev.lengthComputable && ev.total) onProgress?.(0.2 + (ev.loaded / ev.total) * 0.75);
      }, ext === 'glb' || ext === 'gltf' ? '.glb' : `.${ext}`);
      onProgress?.(0.95);
      // Heavy models are made cheap without touching the picture: texture
      // budget, sibling merging, shadow-caster cap. See modelBudget.ts for why
      // this beats shrinking the render resolution.
      const meshes = result.meshes as Mesh[];
      const root = meshes[0];
      let optimised: ModelBudgetReport | null = null;
      if (root) {
        optimised = optimiseImportedModel(root, this.scene, {
          maxTextureSize: this.settings.renderer.maxTextureSize,
        });
      }
      // New geometry needs its own LOD chains; the next frame builds them.
      const lod = this.getLod();
      if (root && lod) {
        for (const mesh of meshes) lod.build(mesh);
      }
      onProgress?.(1);
      return { meshes, name: file.name, optimised };
    } catch (err) {
      this.log('error', 'assets', `Import failed for ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
  }

  setGridVisible(visible: boolean) {
    this.gridMesh?.setEnabled(visible);
  }

  getGridVisible(): boolean {
    return this.gridMesh?.isEnabled() ?? false;
  }

  screenshot(): string | null {
    if (!this.engine) return null;
    const canvas = this.engine.getRenderingCanvas();
    if (!canvas) return null;
    try {
      return canvas.toDataURL('image/jpeg', 0.82);
    } catch {
      return null;
    }
  }

  resize() {
    this.engine?.resize();
  }

  dispose() {
    this.disposed = true;
    try {
      this.runtime.dispose();
      this.gizmos.dispose();
      this.audio.dispose();
      this.physics.dispose();
      this.postfx.dispose();
      this.environment.dispose();
      this.sync.dispose();
      if (this.watchdog !== null) window.clearInterval(this.watchdog);
      this.watchdog = null;
      this.lighting.dispose();
      this.scene?.dispose();
      this.engine?.dispose();
    } catch (err) {
      console.warn('[nexo] dispose warning', err);
    }
    if (this.visibilityHandler) document.removeEventListener('visibilitychange', this.visibilityHandler);
    if (this.resizeHandler) window.removeEventListener('resize', this.resizeHandler);
    this.events.clear();
  }
}
