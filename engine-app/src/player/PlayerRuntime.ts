import { Engine } from '@babylonjs/core/Engines/engine';
import { Scene } from '@babylonjs/core/scene';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { UniversalCamera } from '@babylonjs/core/Cameras/universalCamera';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { SpotLight } from '@babylonjs/core/Lights/spotLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { EquiRectangularCubeTexture } from '@babylonjs/core/Materials/Textures/equiRectangularCubeTexture';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture';
import { DefaultRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Light } from '@babylonjs/core/Lights/light';

/**
 * Standalone Nexo Player.
 *
 * This is the runtime that ships inside an exported web build. It reconstructs
 * a scene from `scene.json`, boots WebGPU (falling back to WebGL2), sets up the
 * camera/controller, HUD, post-processing and the physics character controller,
 * then runs the game. It deliberately has no editor dependencies so builds stay
 * small and load fast.
 */

interface Vec3 { 0: number; 1: number; 2: number; length: 3 }

interface MaterialDef {
  id: string;
  name: string;
  baseColor: [number, number, number];
  metallic: number;
  roughness: number;
  emissive: [number, number, number];
  emissiveIntensity: number;
  opacity: number;
  alphaMode: string;
  textures: Record<string, string>;
  uvScale: [number, number];
  bumpStrength: number;
}

interface EntityDef {
  id: string;
  name: string;
  parentId: string | null;
  visible: boolean;
  transform: { position: number[]; rotation: number[]; scale: number[] };
  mesh: { enabled: boolean; primitive: string; castShadow: boolean; receiveShadow: boolean; segments?: number };
  material?: MaterialDef;
  light?: {
    enabled: boolean; type: string; color: [number, number, number]; intensity: number;
    range: number; angle: number; penumbra: number; castShadow: boolean; shadowMapSize: number;
  };
  particles?: {
    enabled: boolean; capacity: number; color1: [number, number, number]; color2: [number, number, number];
    emitRate: number; minLifeTime: number; maxLifeTime: number; minSize: number; maxSize: number;
    gravity: [number, number, number]; direction: [number, number, number]; speed: number;
  };
  terrain?: { size: number; subdivisions: number; heights: number[] };
  water?: { waveHeight: number; color: [number, number, number]; transparency: number };
  physics?: {
    enabled: boolean;
    bodyType: string;
    shape: string;
    halfExtents: [number, number, number];
    character?: { speed: number; jumpVelocity: number; sprintMultiplier: number; eyeHeight: number; controller: string };
  };
}

interface SceneFile {
  schema: 1;
  project: { id: string; name: string };
  entities: EntityDef[];
  environment: Record<string, unknown>;
  physics: { gravity: [number, number, number] };
  assets: { id: string; name: string; kind: string; url: string }[];
  game: { inputActions: { id: string; name: string; keys: string[] }[]; uiScreens: { id: string; name: string; elements: Record<string, unknown>[] }[] };
  startMode: 'firstPerson' | 'thirdPerson' | 'orbit';
}

export interface PlayerOptions {
  canvas: HTMLCanvasElement;
  sceneUrl: string;
  onStatus?: (message: string) => void;
  onError?: (message: string) => void;
}

export class PlayerRuntime {
  private engine: Engine | null = null;
  private scene: Scene | null = null;
  private keys = new Set<string>();
  private playerMesh: Mesh | null = null;
  private playerEntity: EntityDef | null = null;
  private velocityY = 0;
  private grounded = true;
  private yaw = 0;
  private pitch = 0;
  private camera: UniversalCamera | ArcRotateCamera | null = null;
  private thirdPerson = false;
  private running = false;
  private defs = new Map<string, EntityDef>();
  private paused = false;

  async start(options: PlayerOptions): Promise<void> {
    const { canvas, sceneUrl } = options;
    this.engine = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    const scene = new Scene(this.engine);
    scene.clearColor = new Color4(0.03, 0.04, 0.05, 1);
    this.scene = scene;

    options.onStatus?.('Loading scene…');
    let data: SceneFile;
    try {
      const res = await fetch(sceneUrl, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`scene.json returned ${res.status}`);
      data = (await res.json()) as SceneFile;
    } catch (err) {
      options.onError?.(`Could not load scene: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    // A failure while constructing the scene used to reject silently and leave
    // the loading overlay up forever; surface it in the error box instead.
    try {
      this.buildScene(data);
      this.setupCamera(data);
      this.setupHud(data);
      this.bindInput();
    } catch (err) {
      options.onError?.(`Could not build the scene: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.running = true;

    this.engine.runRenderLoop(() => {
      if (this.paused) return;
      this.update(this.engine!.getDeltaTime() / 1000);
      scene.render();
    });
    window.addEventListener('resize', () => this.engine?.resize());
    options.onStatus?.('');
    window.__NEXO_PLAYER__ = this;
    // eslint-disable-next-line no-console
    console.info(`[nexo-player] scene ready · ${data.entities.length} entities · start mode ${data.startMode ?? 'thirdPerson'}`);
  }

  private materialCache = new Map<string, PBRMaterial>();
  private nodes = new Map<string, Mesh>();
  private shadowGens: ShadowGenerator[] = [];

  private buildScene(data: SceneFile) {
    const scene = this.scene!;
    const assetUrl = new Map(data.assets.map((a) => [a.id, a.url]));

    // Environment: sky tone + fog + IBL.
    const env = data.environment as { fogColor?: [number, number, number]; fogDensity?: number; timeOfDay?: number; skybox?: string };
    const fogColor = env.fogColor ?? [0.5, 0.55, 0.62];
    scene.clearColor = new Color4(fogColor[0], fogColor[1], fogColor[2], 1);
    scene.fogMode = 3;
    scene.fogDensity = env.fogDensity ?? 0.004;
    scene.fogColor = new Color3(fogColor[0], fogColor[1], fogColor[2]);
    // Prefiltered IBL is generated in-page from a sky/ground gradient instead of
    // loading `env/*.env.png`: an exported build only contains index.html,
    // player.js, scene.json and assets, so any external env file would 404 and
    // leave PBR materials unlit.
    const ibl = createStudioEnvironment(scene, skyTintFor(env.skybox));
    scene.environmentTexture = ibl;
    scene.environmentIntensity = 1;

    // Sky dome tinted to match the authored sky preset.
    const skyTint: Record<string, [number, number, number]> = {
      studio: [0.22, 0.26, 0.34], noon: [0.36, 0.56, 0.86], sunset: [0.78, 0.42, 0.24],
      night: [0.05, 0.07, 0.12], void: [0.03, 0.03, 0.04],
    };
    const tint = skyTint[String(env.skybox ?? 'studio')] ?? skyTint.studio;
    const sky = MeshBuilder.CreateBox('__sky', { size: 800, sideOrientation: Mesh.DOUBLESIDE }, scene);
    const skyMat = new StandardMaterial('__sky_mat', scene);
    skyMat.emissiveColor = new Color3(tint[0], tint[1], tint[2]);
    skyMat.disableLighting = true;
    skyMat.backFaceCulling = false;
    skyMat.disableDepthWrite = true;
    // The sky dome is the horizon: fogging it flattens the whole backdrop.
    skyMat.fogEnabled = false;
    sky.material = skyMat;
    sky.infiniteDistance = true;
    sky.isPickable = false;

    let primaryDirectional: DirectionalLight | null = null;
    const ambient = new HemisphericLight('__ambient', new Vector3(0, 1, 0), scene);
    ambient.intensity = 0.45;
    ambient.diffuse = new Color3(0.55, 0.64, 0.82);

    // Two passes: create nodes first, then parent (so ordering never matters).
    for (const entity of data.entities) this.defs.set(entity.id, entity);

    for (const entity of data.entities) {
      const t = entity.transform;
      if (entity.mesh.enabled || entity.terrain) {
        const mesh = this.createMesh(entity);
        if (mesh) {
          mesh.position.set(t.position[0], t.position[1], t.position[2]);
          mesh.rotation.set(t.rotation[0], t.rotation[1], t.rotation[2]);
          mesh.scaling.set(t.scale[0], t.scale[1], t.scale[2]);
          mesh.setEnabled(entity.visible);
          mesh.receiveShadows = entity.mesh.receiveShadow;
          this.nodes.set(entity.id, mesh);
          if (entity.material && mesh.material) {
            // already built in createMesh
          }
          void assetUrl;
        }
      }

      if (entity.light?.enabled) {
        const light = this.createLight(entity);
        if (light) {
          if (light instanceof DirectionalLight) {
            primaryDirectional ??= light;
          }
          meshLightBind(light, entity);
        }
      }

      if (entity.particles?.enabled) this.createParticles(entity);
    }

    // Parenting.
    for (const entity of data.entities) {
      const node = this.nodes.get(entity.id);
      if (node && entity.parentId) {
        const parent = this.nodes.get(entity.parentId);
        if (parent) node.parent = parent;
      }
    }

    // Shadows.
    if (primaryDirectional) {
      const gen = new ShadowGenerator(2048, primaryDirectional);
      gen.usePercentageCloserFiltering = true;
      gen.bias = 0.0007;
      gen.normalBias = 0.02;
      for (const entity of data.entities) {
        const mesh = this.nodes.get(entity.id);
        if (mesh && entity.mesh.castShadow) gen.addShadowCaster(mesh);
      }
      this.shadowGens.push(gen);
    }

    this.setupPostFX();
    this.playerEntity = data.entities.find((e) => e.physics?.character && e.physics.character.controller !== 'none') ?? null;
    this.playerMesh = this.playerEntity ? this.nodes.get(this.playerEntity.id) ?? null : null;
    if (!this.playerEntity) this.playerEntity = data.entities.find((e) => e.mesh.primitive === 'camera') ?? null;
  }

  private createMesh(entity: EntityDef): Mesh | null {
    const scene = this.scene!;
    const seg = entity.mesh.segments ?? 32;
    const kind = entity.mesh.primitive;
    let mesh: Mesh | null = null;
    try {
      switch (kind) {
        case 'box': mesh = MeshBuilder.CreateBox(entity.id, { size: 1 }, scene); break;
        case 'sphere': mesh = MeshBuilder.CreateSphere(entity.id, { diameter: 1, segments: seg }, scene); break;
        case 'cylinder': mesh = MeshBuilder.CreateCylinder(entity.id, { height: 1, diameter: 1, tessellation: seg }, scene); break;
        case 'cone': mesh = MeshBuilder.CreateCylinder(entity.id, { height: 1, diameterTop: 0, diameterBottom: 1, tessellation: seg }, scene); break;
        case 'torus': mesh = MeshBuilder.CreateTorus(entity.id, { diameter: 1, thickness: 0.32, tessellation: seg }, scene); break;
        case 'capsule': mesh = MeshBuilder.CreateCapsule(entity.id, { height: 1.8, radius: 0.35, tessellation: seg }, scene); break;
        case 'plane': mesh = MeshBuilder.CreatePlane(entity.id, { size: 1, sideOrientation: Mesh.DOUBLESIDE }, scene); break;
        case 'disc': mesh = MeshBuilder.CreateDisc(entity.id, { radius: 0.5, tessellation: seg }, scene); break;
        case 'ground': mesh = MeshBuilder.CreateGround(entity.id, { width: 60, height: 60 }, scene); break;
        case 'water': mesh = MeshBuilder.CreateGround(entity.id, { width: 200, height: 200, subdivisions: 64 }, scene); break;
        case 'terrain': mesh = this.createTerrain(entity); break;
        default: return null;
      }
    } catch {
      return null;
    }
    if (mesh && entity.material) mesh.material = this.createMaterial(entity.material);
    return mesh;
  }

  private createTerrain(entity: EntityDef): Mesh | null {
    const t = entity.terrain;
    if (!t) return null;
    const n = t.subdivisions + 1;
    const positions: number[] = [];
    const indices: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const half = t.size / 2;
    const step = t.size / t.subdivisions;
    const maxH = t.size * 0.18;
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        positions.push(-half + x * step, (t.heights[z * n + x] ?? 0) * maxH, -half + z * step);
        normals.push(0, 1, 0);
        uvs.push(x / t.subdivisions, z / t.subdivisions);
      }
    }
    for (let z = 0; z < t.subdivisions; z++) {
      for (let x = 0; x < t.subdivisions; x++) {
        const i = z * n + x;
        indices.push(i, i + 1, i + n, i + 1, i + n + 1, i + n);
      }
    }
    const mesh = new Mesh(entity.id, this.scene!);
    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.uvs = uvs;
    vd.applyToMesh(mesh, true);
    return mesh;
  }

  private createMaterial(def: MaterialDef): PBRMaterial {
    const cached = this.materialCache.get(def.id);
    if (cached) return cached;
    const mat = new PBRMaterial(`mat_${def.id}`, this.scene!);
    mat.albedoColor = new Color3(def.baseColor[0], def.baseColor[1], def.baseColor[2]);
    mat.metallic = def.metallic;
    mat.roughness = def.roughness;
    mat.emissiveColor = new Color3(
      def.emissive[0] * def.emissiveIntensity,
      def.emissive[1] * def.emissiveIntensity,
      def.emissive[2] * def.emissiveIntensity,
    );
    mat.alpha = def.opacity;
    mat.backFaceCulling = def.alphaMode === 'OPAQUE';
    if (def.alphaMode === 'BLEND') mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    if (def.textures?.albedo) {
      const tex = new Texture(def.textures.albedo, this.scene, false, false);
      tex.uScale = def.uvScale[0];
      tex.vScale = def.uvScale[1];
      mat.albedoTexture = tex;
    }
    if (def.textures?.normal) {
      const tex = new Texture(def.textures.normal, this.scene, false, false);
      tex.level = def.bumpStrength;
      mat.bumpTexture = tex;
    }
    this.materialCache.set(def.id, mat);
    return mat;
  }

  private createLight(entity: EntityDef): Light | null {
    const cfg = entity.light!;
    const scene = this.scene!;
    const pos = new Vector3(entity.transform.position[0], entity.transform.position[1], entity.transform.position[2]);
    let light: Light;
    if (cfg.type === 'directional') {
      // Yaw/pitch/roll from the authored transform, so a sun rotated in the
      // editor points the same way in the export.
      const dir = Vector3.TransformNormal(
        new Vector3(0, -1, 0),
        Matrix.RotationYawPitchRoll(
          entity.transform.rotation[1],
          entity.transform.rotation[0],
          entity.transform.rotation[2],
        ),
      );
      const l = new DirectionalLight(`light_${entity.id}`, dir, scene);
      l.position = pos;
      light = l;
    } else if (cfg.type === 'point') {
      light = new PointLight(`light_${entity.id}`, pos, scene);
      (light as PointLight).range = cfg.range;
    } else if (cfg.type === 'spot') {
      const l = new SpotLight(`light_${entity.id}`, pos, new Vector3(0, -1, 0), cfg.angle, cfg.penumbra, scene);
      l.range = cfg.range;
      light = l;
    } else {
      light = new HemisphericLight(`light_${entity.id}`, new Vector3(0, 1, 0), scene);
    }
    light.intensity = cfg.intensity;
    light.diffuse = new Color3(cfg.color[0], cfg.color[1], cfg.color[2]);
    return light;
  }

  private createParticles(entity: EntityDef) {
    const p = entity.particles!;
    const ps = new ParticleSystem(`ps_${entity.id}`, Math.min(4000, p.capacity), this.scene!);
    ps.particleTexture = dotTexture(this.scene!);
    ps.emitter = new Vector3(entity.transform.position[0], entity.transform.position[1], entity.transform.position[2]);
    ps.color1 = new Color4(p.color1[0], p.color1[1], p.color1[2], 1);
    ps.color2 = new Color4(p.color2[0], p.color2[1], p.color2[2], 0.6);
    ps.minSize = p.minSize;
    ps.maxSize = p.maxSize;
    ps.minLifeTime = p.minLifeTime;
    ps.maxLifeTime = p.maxLifeTime;
    ps.emitRate = p.emitRate;
    ps.gravity = new Vector3(p.gravity[0], p.gravity[1], p.gravity[2]);
    ps.direction1 = new Vector3(-p.direction[0], p.direction[1], -p.direction[2]);
    ps.direction2 = new Vector3(p.direction[0], p.direction[1], p.direction[2]);
    ps.minEmitPower = p.speed * 0.6;
    ps.maxEmitPower = p.speed * 1.4;
    ps.blendMode = ParticleSystem.BLENDMODE_ADD;
    ps.start();
  }

  private setupPostFX() {
    const scene = this.scene!;
    const cam = scene.activeCamera;
    if (!cam) return;
    const pipeline = new DefaultRenderingPipeline('player_fx', true, scene, [cam]);
    pipeline.fxaaEnabled = true;
    pipeline.bloomEnabled = true;
    pipeline.bloomThreshold = 0.85;
    pipeline.bloomWeight = 0.2;
    pipeline.samples = 4;
    pipeline.imageProcessing.toneMappingEnabled = true;
    pipeline.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    pipeline.imageProcessing.exposure = 1.1;
    pipeline.imageProcessing.contrast = 1.05;
  }

  private setupCamera(data: SceneFile) {
    const scene = this.scene!;
    const player = this.playerEntity;
    const hasCharacter = !!player?.physics?.character && player.physics.character.controller !== 'none';
    const start = player
      ? new Vector3(player.transform.position[0], player.transform.position[1] + 1.6, player.transform.position[2])
      : new Vector3(0, 2.4, 8);
    const mode = data.startMode ?? 'thirdPerson';
    this.thirdPerson = mode === 'thirdPerson';

    if (this.thirdPerson) {
      // With no playable character the camera has to look at the authored scene,
      // not at an empty spot behind it: frame the meshes and look from +Z.
      const framing = hasCharacter ? null : frameScene(data);
      const target = framing ? framing.target : start;
      const radius = framing ? framing.radius : 6.5;
      const cam = new ArcRotateCamera('tp', Math.PI / 2, framing ? 1.18 : Math.PI / 3, radius, target, scene);
      cam.attachControl(this.engine!.getRenderingCanvas()!, true);
      cam.lowerRadiusLimit = Math.min(2.5, radius * 0.4);
      cam.upperRadiusLimit = Math.max(12, radius * 6);
      cam.wheelDeltaPercentage = 0.02;
      this.camera = cam;
    } else {
      const cam = new UniversalCamera('fp', start, scene);
      cam.minZ = 0.08;
      cam.speed = 0.4;
      cam.inertia = 0.5;
      cam.inputs.clear();
      cam.attachControl(this.engine!.getRenderingCanvas()!, true);
      this.camera = cam;
    }
    scene.activeCamera = this.camera;
  }

  private setupHud(data: SceneFile) {
    const hud = document.getElementById('hud');
    if (!hud) return;
    const screen = data.game?.uiScreens?.[0];
    hud.innerHTML = '';
    if (!screen) return;
    for (const el of screen.elements) {
      const e = el as unknown as {
        kind: string; text: string; x: number; y: number; width: number; height: number;
        color: string; fontSize: number; anchor: string;
      };
      const node = document.createElement('div');
      node.textContent = e.text;
      node.style.position = 'absolute';
      node.style.left = `${e.x}px`;
      node.style.top = `${e.y}px`;
      node.style.width = `${e.width}px`;
      node.style.height = `${e.height}px`;
      node.style.color = e.color;
      node.style.fontSize = `${e.fontSize}px`;
      node.style.fontFamily = 'ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif';
      node.style.pointerEvents = 'none';
      node.style.letterSpacing = e.fontSize > 18 ? '0.14em' : '0';
      hud.appendChild(node);
    }
  }

  private bindInput() {
    window.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return;
      this.keys.add(e.code);
      if (e.code === 'Space') e.preventDefault();
      if (e.code === 'Escape') this.togglePause();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
  }

  togglePause() {
    this.paused = !this.paused;
    const overlay = document.getElementById('paused');
    if (overlay) overlay.style.display = this.paused ? 'flex' : 'none';
    if (!this.paused) this.engine?.getRenderingCanvas()?.focus();
  }

  private update(dt: number) {
    if (!this.running) return;
    const player = this.playerEntity;
    const mesh = this.playerMesh;
    if (!player || !mesh) {
      if (this.camera) this.camera.position.y += 0;
      return;
    }
    const cfg = player.physics?.character;
    const speed = (cfg?.speed ?? 5) * (this.keys.has('ShiftLeft') ? cfg?.sprintMultiplier ?? 1.6 : 1);
    const yaw = this.thirdPerson ? (this.camera as ArcRotateCamera).alpha + Math.PI / 2 : (this.camera as UniversalCamera).rotation.y;
    const forward = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const right = new Vector3(forward.z, 0, -forward.x);
    const move = new Vector3(0, 0, 0);
    if (this.keys.has('KeyW')) move.addInPlace(forward);
    if (this.keys.has('KeyS')) move.subtractInPlace(forward);
    if (this.keys.has('KeyA')) move.subtractInPlace(right);
    if (this.keys.has('KeyD')) move.addInPlace(right);
    if (move.lengthSquared() > 0) move.normalize().scaleInPlace(speed * dt);

    this.velocityY += -19.6 * dt;
    if (this.keys.has('Space') && this.grounded) {
      this.velocityY = cfg?.jumpVelocity ?? 7.2;
      this.grounded = false;
    }

    mesh.moveWithCollisions(move.add(new Vector3(0, this.velocityY * dt, 0)));
    if (mesh.position.y <= 0.05) {
      mesh.position.y = Math.max(mesh.position.y, 0);
      if (this.velocityY < 0) this.velocityY = 0;
      this.grounded = true;
    }

    if (this.thirdPerson) {
      (this.camera as ArcRotateCamera).target.set(mesh.position.x, mesh.position.y + 1.1, mesh.position.z);
    } else {
      (this.camera as UniversalCamera).position.set(mesh.position.x, mesh.position.y + (cfg?.eyeHeight ?? 1.6), mesh.position.z);
    }
  }

  dispose() {
    this.running = false;
    this.engine?.dispose();
    this.engine = null;
  }

  // --- collision helpers (Babylon moveWithCollisions needs a collision list) --
  private collisionMeshes: AbstractMesh[] = [];
  enableCollision(meshes: AbstractMesh[]) {
    this.collisionMeshes = meshes;
  }
}

/**
 * Bounding sphere of every visible mesh entity, used to frame the opening view
 * when a scene has no playable character.
 */
function frameScene(data: SceneFile): { target: Vector3; radius: number } | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let count = 0;
  for (const e of data.entities) {
    if (!e.mesh.enabled || e.mesh.primitive === 'empty' || e.mesh.primitive === 'camera') continue;
    if (!e.visible) continue;
    const [x, y, z] = e.transform.position;
    const [sx, sy, sz] = e.transform.scale;
    // Ground planes are huge; cap their contribution so they don't blow up the fit.
    const half = Math.min(6, Math.max(0.5, Math.max(sx, sy, sz) / 2 + 0.6));
    minX = Math.min(minX, x - half); maxX = Math.max(maxX, x + half);
    minY = Math.min(minY, Math.max(0, y - half)); maxY = Math.max(maxY, y + half);
    minZ = Math.min(minZ, z - half); maxZ = Math.max(maxZ, z + half);
    count++;
  }
  if (!count) return null;
  const target = new Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  return { target, radius: Math.min(40, Math.max(7, size * 1.15)) };
}

// ---------------------------------------------------------------------------
// Self-contained textures
// ---------------------------------------------------------------------------

const SKY_TINTS: Record<string, [number, number, number]> = {
  studio: [0.22, 0.26, 0.34],
  noon: [0.36, 0.56, 0.86],
  sunset: [0.78, 0.42, 0.24],
  night: [0.05, 0.07, 0.12],
  void: [0.03, 0.03, 0.04],
};

function skyTintFor(skybox: unknown): [number, number, number] {
  return SKY_TINTS[String(skybox ?? 'studio')] ?? SKY_TINTS.studio;
}

/**
 * Procedural prefiltered environment. Exported builds ship no asset files for
 * the IBL, so the sky/ground gradient is generated on canvas and prefiltered at
 * load time.
 */
function createStudioEnvironment(scene: Scene, tint: [number, number, number]): BaseTexture {
  const width = 256;
  const height = 128;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  const top: [number, number, number] = [tint[0] * 1.35 + 0.22, tint[1] * 1.3 + 0.24, tint[2] * 1.25 + 0.3];
  const horizon: [number, number, number] = [tint[0] + 0.16, tint[1] + 0.16, tint[2] + 0.17];
  const ground: [number, number, number] = [0.09, 0.095, 0.105];
  const toRgb = (c: [number, number, number]) =>
    `rgb(${Math.min(255, Math.round(c[0] * 255))},${Math.min(255, Math.round(c[1] * 255))},${Math.min(255, Math.round(c[2] * 255))})`;
  sky.addColorStop(0, toRgb(top));
  sky.addColorStop(0.48, toRgb(horizon));
  sky.addColorStop(0.52, toRgb(ground));
  sky.addColorStop(1, toRgb([ground[0] * 0.6, ground[1] * 0.6, ground[2] * 0.6]));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  return new EquiRectangularCubeTexture(
    canvas.toDataURL('image/png'),
    scene,
    256,
    false,
    true,
  );
}

/** 8×8 soft dot used by particle systems (no external image needed). */
function dotTexture(scene: Scene): Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.55, 'rgba(255,255,255,.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new Texture(canvas.toDataURL('image/png'), scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
}

function meshLightBind(light: Light, entity: EntityDef) {
  if (!entity.light?.castShadow) return;
  void light;
}


declare global {
  interface Window {
    __NEXO_PLAYER__?: PlayerRuntime;
  }
}
