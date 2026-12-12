import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { buildGeometry, type GeometryKind, type GeometryOptions } from './native/geometry';
import { optimiseImportedModel } from './optimise/modelBudget';
import { library } from '../state/libraryStore';

/**
 * `library://<id>` → a same-origin object URL created from the stored blob.
 * Any other URL is returned untouched. Object URLs are revoked on a delay: the
 * loader reads them asynchronously and a premature revoke yields a model that
 * silently never appears.
 */
/**
 * The loader plugin for a model file, derived from its *original* name.
 *
 * A `blob:` URL has no extension, so Babylon cannot tell a GLB from a JSON
 * scene and tries the wrong parser ("importMesh has failed JSON parse"). The
 * library keeps the real file name, so the plugin is chosen from that and passed
 * explicitly.
 */
function pluginExtensionFor(modelUrl: string, modelName?: string): string | undefined {
  const source = (modelName || modelUrl).split('?')[0].split('#')[0];
  const ext = source.includes('.') ? source.slice(source.lastIndexOf('.') + 1).toLowerCase() : '';
  if (!ext) return undefined;
  // The glTF plugin handles both containers.
  if (ext === 'gltf') return '.glb';
  return `.${ext}`;
}

/** Object URLs created for library blobs, freed once their import finished. */
const pendingObjectUrls = new Map<string, boolean>();

async function resolveModelUrl(url: string): Promise<string> {
  if (!url.startsWith('library://')) return url;
  const blob = await library.blobForUrl(url);
  if (!blob) throw new Error(`Library entry for ${url} is missing`);
  const objectUrl = URL.createObjectURL(blob);
  // Revoked later *and* after the SceneLoader promise settles (see
  // `releaseObjectUrl` below) — a fixed timeout alone is a race with big files.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
  pendingObjectUrls.set(objectUrl, true);
  return objectUrl;
}
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { SpotLight } from '@babylonjs/core/Lights/spotLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// Static (not dynamic) import: the glTF loader registers its plugin on import,
// and a static import lets Rollup put it in the same chunk as the engine instead
// of a separate request at model-load time.
import '@babylonjs/loaders/glTF';
import type { WaterMaterial } from '@babylonjs/materials/water/waterMaterial';
import { GridMaterial } from '@babylonjs/materials/grid/gridMaterial';
import type { Light } from '@babylonjs/core/Lights/light';
import type { Scene } from '@babylonjs/core/scene';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { RenderingManager } from './RenderingManager';
import type {
  Entity,
  MaterialComponent,
  PrimitiveKind,
  ProjectDocument,
  TextureSlot,
} from './types';

const RAD_TO_DEG = 180 / Math.PI;

/** Tag marking a light entity that the environment rig adopts. */
export const RIG_LIGHT_TAG = 'rig-light';

export interface EntityHandles {
  node: TransformNode;
  mesh?: Mesh;
  light?: Light;
  particles?: ParticleSystem;
  material?: PBRMaterial | StandardMaterial | WaterMaterial;
  /** Last modelUrl loaded into a `model` entity (avoids reloading on every sync). */
  modelUrl?: string;
  /** Child node that GLB content is parented to. */
  modelNode?: TransformNode;
}

/**
 * Projects the scene document into Babylon objects.
 *
 * `sync()` is authoritative after a document change (load, undo, agent action):
 * it diffs entity lists, creates/removes handles and applies every component.
 * `syncTransforms()` is the cheap path used when the *editor* is dragging a
 * gizmo — the document is updated from the runtime in that direction.
 */
/**
 * Palette parts for a generated mesh, in the order native/geometry.cpp marks
 * them with `markPart()`. The signed material names ("tree:Trunk") already exist
 * in the default material list, so a generated tree comes out with bark and
 * foliage instead of flat white geometry.
 */
const PART_NAMES: Record<GeometryKind, string[]> = {
  tree: ['tree:Trunk', 'tree:Canopy'],
  rock: ['rock:Rock'],
  bush: ['bush:Bush'],
  terrain: [],
  house: ['house:Walls', 'house:Roof'],
};

export class SceneSync {
  private sys: RenderingManager;
  private handles = new Map<string, EntityHandles>();
  private materialCache = new Map<string, PBRMaterial | StandardMaterial | WaterMaterial>();
  private textureCache = new Map<string, Texture>();
  private doc: ProjectDocument | null = null;
  /** Last GLB import failure, shown by the console panel / QA. */
  lastModelError: { url: string; message: string; at: number } | null = null;
  /** Meshes created by GLB imports (per entity id). */
  loadedModels = new Map<string, string[]>();

  constructor(sys: RenderingManager) {
    this.sys = sys;
  }

  get scene(): Scene {
    if (!this.sys.scene) throw new Error('Scene not initialised');
    return this.sys.scene;
  }

  /** Resolves the entity id that owns a Babylon mesh (walking up the hierarchy). */
  entityIdForMesh(mesh: AbstractMesh): string | null {
    let node: import('@babylonjs/core/node').Node | null = mesh;
    while (node) {
      const id = node.metadata?.nexoEntityId as string | undefined;
      if (id) return id;
      node = node.parent;
    }
    return null;
  }

  getHandle(id: string): EntityHandles | undefined {
    return this.handles.get(id);
  }

  getMesh(id: string): Mesh | undefined {
    return this.handles.get(id)?.mesh;
  }

  allMeshes(): Mesh[] {
    const out: Mesh[] = [];
    for (const h of this.handles.values()) if (h.mesh) out.push(h.mesh);
    return out;
  }

  /** Full reconciliation of the Babylon scene against the document. */
  sync(doc: ProjectDocument) {
    this.doc = doc;
    const seen = new Set<string>();

    // Build a stable parent-first ordering so parenting always resolves.
    const ordered = orderEntities(doc.entities);

    for (const entity of ordered) {
      seen.add(entity.id);
      let handle = this.handles.get(entity.id);
      if (!handle || handle.mesh?.isDisposed()) {
        handle = this.createHandle(entity);
        this.handles.set(entity.id, handle);
      }
      this.applyEntity(handle, entity, doc);
    }

    // Dispose handles whose entity disappeared.
    for (const [id, handle] of Array.from(this.handles)) {
      if (!seen.has(id)) {
        this.disposeHandle(handle);
        this.handles.delete(id);
      }
    }

    this.syncMaterialLibrary(doc);
    this.syncShadowCasters(doc);
  }

  /**
   * Keeps the sun's shadow map render list in step with the document: every
   * geometry entity that casts shadows is registered once, disposed meshes are
   * dropped, and the floor receives shadows.
   */
  private syncShadowCasters(doc: ProjectDocument) {
    const gen = this.sys.lighting?.getSunShadows();
    if (!gen) return;
    const wanted = new Set<AbstractMesh>();
    for (const entity of doc.entities) {
      const handle = this.handles.get(entity.id);
      if (!handle?.mesh) continue;
      if (entity.mesh.castShadow && entity.visible) wanted.add(handle.mesh);
      handle.mesh.receiveShadows = entity.mesh.receiveShadow;
    }
    const current = gen.getShadowMap()?.renderList ?? [];
    for (const mesh of current) {
      if (!wanted.has(mesh) || mesh.isDisposed()) gen.removeShadowCaster(mesh, false);
    }
    for (const mesh of wanted) {
      if (!current.includes(mesh)) gen.addShadowCaster(mesh, false);
    }
  }

  private syncMaterialLibrary(doc: ProjectDocument) {
    // Keep shared materials in sync with the document material list.
    for (const mat of doc.materials) this.getOrCreateMaterial(mat);
  }

  /**
   * Entities that render an *environment* light for the default scene.
   *
   * The document's `Sun` / `Sky Fill` entities describe the sky rig, which is
   * owned by `LightingRig` + `EnvironmentRig` (they drive direction, colour,
   * intensity and shadows from time-of-day/weather). Spawning a second Babylon
   * light for them would double the lighting and bypass the day-night cycle, so
   * the rig adopts these entities instead: their editor transform is pushed onto
   * the rig light, which is what the inspector and gizmo operate on.
   */
  isRigLightEntity(entity: Entity): boolean {
    return entity.tags?.includes(RIG_LIGHT_TAG) ?? false;
  }

  /** Applies an entity transform to the rig light that adopts it. */
  private applyRigLightTransform(entity: Entity) {
    const rig = this.sys.lighting;
    if (!rig) return;
    if (entity.mesh.primitive === 'directionalLight') {
      // Rotation (pitch/yaw) becomes the sun direction; position is informational.
      const e = entity.transform.rotation;
      const dir = new Vector3(
        Math.sin(e[1] || 0) * Math.cos(e[0] || 0),
        -Math.sin(e[0] || 0) - 0.35,
        Math.cos(e[1] || 0) * Math.cos(e[0] || 0),
      );
      if (dir.lengthSquared() > 1e-6) rig.sun.direction = dir.normalize();
      rig.sun.intensity = Math.max(0, entity.light?.intensity ?? rig.sun.intensity);
      if (entity.light?.castShadow === false) rig.sun.shadowEnabled = false;
    } else if (entity.mesh.primitive === 'hemisphericLight') {
      rig.ambient.intensity = Math.max(0, entity.light?.intensity ?? rig.ambient.intensity);
    }
  }

  /** Cheap transform-only update (used while dragging gizmos / playing). */
  syncTransforms(doc: ProjectDocument) {
    this.doc = doc;
    for (const entity of doc.entities) {
      const handle = this.handles.get(entity.id);
      if (!handle) continue;
      applyTransform(handle.node, entity);
    }
  }

  /** Reads the current runtime transform back into the document entity. */
  readTransform(id: string, entity: Entity) {
    const handle = this.handles.get(id);
    if (!handle) return;
    const t = handle.node;
    entity.transform.position = [t.position.x, t.position.y, t.position.z];
    entity.transform.rotation = [t.rotation.x, t.rotation.y, t.rotation.z];
    entity.transform.scale = [t.scaling.x, t.scaling.y, t.scaling.z];
  }

  private createHandle(entity: Entity): EntityHandles {
    const kind = entity.mesh.primitive;
    const node = new TransformNode(`node_${entity.id}`, this.scene);
    node.metadata = { nexoEntityId: entity.id };
    node.rotationQuaternion = null;

    const handle: EntityHandles = { node };

    // --- Geometry ---
    if (isGeometryKind(kind)) {
      const mesh = this.buildMesh(entity);
      if (mesh) {
        // Compound props nest their parts under the *entity node* (not under the
        // pivot mesh) so the entity transform composes exactly once and the
        // parts stay reachable through `descendantMeshes`.
        if (entity.mesh.compound) {
          for (const child of [...mesh.getChildMeshes(false)]) child.parent = node;
          mesh.metadata = { ...(mesh.metadata ?? {}), compoundParts: true };
        }
        mesh.parent = node;
        mesh.metadata = { nexoEntityId: entity.id };
        mesh.rotation.set(0, 0, 0);
        handle.mesh = mesh;
      } else if (kind === 'model' && entity.mesh.modelUrl) {
        // GLB assets (such as Blender-built ones) load asynchronously into a
        // child node of the entity node, so the entity transform applies to the
        // whole model. The load happens after the scene root exists, which is
        // the condition Babylon's glTF file loader needs.
        handle.modelUrl = entity.mesh.modelUrl;
        const loaderNode = new TransformNode(`model_${entity.id}`, this.scene);
        loaderNode.parent = node;
        loaderNode.metadata = { nexoEntityId: entity.id };
        handle.modelNode = loaderNode;
        void this.loadModelInto(entity, loaderNode, handle);
      }
    }

    // --- Lights ---
    // Rig-adopted lights (Sun / Sky Fill) are driven by LightingRig; only
    // user-created lights get their own Babylon Light instance.
    if (!this.isRigLightEntity(entity) &&
      (kind === 'directionalLight' || kind === 'pointLight' || kind === 'spotLight' || kind === 'hemisphericLight')) {
      const light = this.buildLight(entity, node);
      if (light) handle.light = light;
    }

    // --- Particles ---
    if (kind === 'particleSystem') {
      const ps = this.buildParticles(entity);
      if (ps) handle.particles = ps;
    }

    return handle;
  }

  /**
   * Loads a GLB/GLTF model into the entity's node. The imported meshes inherit
   * the entity's material when it has one, and are tagged with the entity id so
   * picking/selection works exactly like a primitive.
   */
  private async loadModelInto(entity: Entity, node: TransformNode, handle: EntityHandles): Promise<void> {
    const url = entity.mesh.modelUrl;
    if (!url) return;
    try {
      // Babylon wants (meshNames, rootUrl, sceneFilename) — split the URL.
      // A `library://<entryId>` URL is a stored blob in IndexedDB, not something
      // the network can fetch, so it is turned into a same-origin object URL
      // first. This is what lets a dropped library model be an ordinary entity.
      const resolved = await resolveModelUrl(url);
      const cut = resolved.lastIndexOf('/');
      const rootUrl = resolved.slice(0, cut + 1);
      const fileName = resolved.slice(cut + 1);
      const result = await SceneLoader.ImportMeshAsync(
        '',
        rootUrl,
        fileName,
        this.scene,
        undefined,
        pluginExtensionFor(resolved, entity.mesh.modelName || entity.name),
      );
      if (resolved !== url && pendingObjectUrls.has(resolved)) {
        pendingObjectUrls.delete(resolved);
        URL.revokeObjectURL(resolved);
      }
      for (const mesh of result.meshes) {
        mesh.parent = node;
        mesh.position.set(0, 0, 0);
        mesh.rotation.set(0, 0, 0);
        mesh.scaling.set(1, 1, 1);
        mesh.metadata = { nexoEntityId: entity.id };
        mesh.isPickable = true;
        mesh.receiveShadows = entity.mesh.receiveShadow;
        if (entity.material) mesh.material = this.getOrCreateMaterial(entity.material);
      }
      // Same budget pass as the drag-and-drop import path: a model entity is
      // often the *heaviest* thing in the scene (it survives save/reload), so it
      // must not be the one that makes the editor soft and slow.
      const root = result.meshes[0];
      if (root) {
        optimiseImportedModel(root, this.scene, {
          maxTextureSize: this.sys.settings.renderer.maxTextureSize,
        });
      }
      const firstMesh = result.meshes.find((m) => m instanceof Mesh) as Mesh | undefined;
      if (firstMesh) handle.mesh = firstMesh;
      this.loadedModels.set(entity.id, result.meshes.map((m) => m.name));
      this.lastModelError = null;
    } catch (err) {
      // Surfaced in the console panel and in QA so a dead asset URL is never silent.
      this.lastModelError = { url, message: err instanceof Error ? err.message : String(err), at: Date.now() };
      console.warn(`[nexo] model load failed for ${url}`, err);
    }
  }

  private buildMesh(entity: Entity): Mesh | null {
    const kind = entity.mesh.primitive;
    const seg = Math.max(4, Math.min(256, entity.mesh.segments ?? 32));
    const scene = this.scene;
    try {
      switch (kind) {
        case 'box':
          return MeshBuilder.CreateBox(`mesh_${entity.id}`, { size: 1, updatable: false }, scene);
        case 'sphere':
          return MeshBuilder.CreateSphere(`mesh_${entity.id}`, { diameter: 1, segments: seg }, scene);
        case 'cylinder':
          return MeshBuilder.CreateCylinder(`mesh_${entity.id}`, { height: 1, diameter: 1, tessellation: seg }, scene);
        case 'cone':
          return MeshBuilder.CreateCylinder(`mesh_${entity.id}`, { height: 1, diameterTop: 0, diameterBottom: 1, tessellation: seg }, scene);
        case 'plane':
          return MeshBuilder.CreatePlane(`mesh_${entity.id}`, { size: 1, sideOrientation: Mesh.DOUBLESIDE }, scene);
        case 'disc':
          return MeshBuilder.CreateDisc(`mesh_${entity.id}`, { radius: 0.5, tessellation: seg }, scene);
        case 'torus':
          return MeshBuilder.CreateTorus(`mesh_${entity.id}`, { diameter: 1, thickness: 0.32, tessellation: seg }, scene);
        case 'capsule':
          return MeshBuilder.CreateCapsule(`mesh_${entity.id}`, { height: 1.8, radius: 0.35, tessellation: seg }, scene);
        case 'ground':
          // Large studio floor: a small plane would expose the dark sky dome
          // edge as a hard horizon line in the default view.
          return MeshBuilder.CreateGround(`mesh_${entity.id}`, { width: 160, height: 160, subdivisions: 2 }, scene);
        case 'water':
          return MeshBuilder.CreateGround(`mesh_${entity.id}`, { width: 200, height: 200, subdivisions: 64 }, scene);
        case 'terrain':
          // The heightmap path used to be unreachable: `buildTerrain` existed but
          // no branch called it, so every terrain entity (including the photo
          // rebuild's own land) silently produced no mesh — a hole where the
          // horizon should be.
          return this.buildTerrain(entity) ?? MeshBuilder.CreateGround(
            `mesh_${entity.id}`, { width: 60, height: 60, subdivisions: 32 }, scene,
          );
        // --- extension pack --------------------------------------------------
        case 'wedge':
          return MeshBuilder.CreateCylinder(`mesh_${entity.id}`, {
            height: 1, diameterTop: 0.001, diameterBottom: 1.42, tessellation: 4,
          }, scene);
          // (a 4-sided cone lying on its side is a wedge; orientation is applied
          // by the entity transform so the user can rotate it like any object)
        case 'hexagon':
          return MeshBuilder.CreateCylinder(`mesh_${entity.id}`, { height: 1, diameter: 1, tessellation: 6 }, scene);
        case 'tube':
          return MeshBuilder.CreateCylinder(`mesh_${entity.id}`, { height: 1, diameter: 1, tessellation: Math.max(12, seg) }, scene);
        case 'pyramid':
          return MeshBuilder.CreateCylinder(`mesh_${entity.id}`, { height: 1, diameterTop: 0, diameterBottom: 1.3, tessellation: 4 }, scene);
        case 'torusKnot':
          return MeshBuilder.CreateTorusKnot(`mesh_${entity.id}`, { radius: 0.4, tube: 0.14, radialSegments: Math.max(24, seg * 2), tubularSegments: Math.max(24, seg * 2) }, scene);
        // Compound shapes are authored as a group of primitives; the entity node
        // carries the transform, so the whole prop moves/scales as one object.
        case 'staircase':
        case 'rock':
        case 'tree':
        case 'pineTree':
        case 'bush':
        case 'house':
        case 'arch':
        case 'pillar':
        case 'fence':
          return this.buildCompound(entity, kind, this.doc);
        default:
          return null;
      }
    } catch (err) {
      console.warn('[nexo] failed to build mesh', kind, err);
      return null;
    }
  }

  /**
   * Compound props (tree, house, rock, …) are authored as a small hierarchy of
   * primitives under the entity node instead of a single Babylon mesh.
   *
   * Why: these shapes read as *objects* rather than blended geometry, they need
   * no texture assets (so the editor stays offline-capable), and the level of
   * detail stays cheat-level low so a software renderer can still draw them.
   * The returned mesh is the visual root of the group and carries the material;
   * framing, picking and selection use the group bounds.
   */
  private buildCompound(entity: Entity, kind: PrimitiveKind, doc?: ProjectDocument | null): Mesh | null {
    const scene = this.scene;
    const parts: { mesh: Mesh; pos?: [number, number, number]; rot?: [number, number, number]; scale?: [number, number, number] }[] = [];
    const build = (name: string, make: () => Mesh): Mesh => {
      const mesh = make();
      mesh.name = `${name}_${entity.id}`;
      return mesh;
    };
    const box = (name: string, w: number, h: number, d: number) =>
      build(name, () => MeshBuilder.CreateBox(`tmp_${name}`, { width: w, height: h, depth: d }, scene));
    const cyl = (name: string, h: number, top: number, bottom: number, tess = 12) =>
      build(name, () => MeshBuilder.CreateCylinder(`tmp_${name}`, { height: h, diameterTop: top, diameterBottom: bottom, tessellation: tess }, scene));
    const ball = (name: string, d: number, seg = 10) =>
      build(name, () => MeshBuilder.CreateSphere(`tmp_${name}`, { diameter: d, segments: seg }, scene));
    const poly = (name: string, h: number, top: number, bottom: number, sides: number) =>
      build(name, () => MeshBuilder.CreateCylinder(`tmp_${name}`, { height: h, diameterTop: top, diameterBottom: bottom, tessellation: sides }, scene));
    /**
     * A mesh whose vertex data comes from the C++ geometry core
     * (native/geometry.cpp via src/engine/native/geometry.ts). Props built this
     * way are gnarled, flat-shaded and *generated*, not recombinations of three
     * Babylon primitives — that difference is most of what makes them read as
     * real objects instead of toy shapes.
     */
    const native = (name: string, kindName: GeometryKind, opts: GeometryOptions): Mesh => {
      const data = buildGeometry(kindName, { detail: 1, seed: 12345, ...opts });
      const mesh = new Mesh(`tmp_${name}`, scene);
      const vd = new VertexData();
      vd.positions = Array.from(data.positions);
      vd.normals = Array.from(data.normals);
      vd.uvs = Array.from(data.uvs);
      vd.indices = Array.from(data.indices);
      vd.applyToMesh(mesh, false);
      // Two material slots for trunk + canopy: split the index buffer the way
      // the C++ core marked it, so a tree is bark *and* foliage instead of one
      // untextured white mesh.
      if (data.partSplit > 0 && data.partSplit < data.indices.length) {
        const total = data.indices.length;
        const verts = data.positions.length / 3;
        mesh.subMeshes = [];
        // (materialIndex, verticesStart, verticesCount, indexStart, indexCount, mesh)
        new SubMesh(0, 0, verts, 0, data.partSplit, mesh);
        new SubMesh(1, 0, verts, data.partSplit, total - data.partSplit, mesh);
      }
      mesh.name = `${name}_${entity.id}`;
      mesh.isPickable = true;
      mesh.receiveShadows = true;
      // Record which palette parts this mesh wants: "tree" → Trunk + Canopy.
      mesh.metadata = { nexoParts: PART_NAMES[kindName] ?? [] };
      return mesh;
    };

    switch (kind) {
      case 'staircase': {
        const steps = 6;
        for (let i = 0; i < steps; i++) {
          parts.push({ mesh: box('Step', 1.2, 0.22, 0.42), pos: [0, 0.11 + i * 0.22, -0.42 * i], scale: [1, 1, 1] });
        }
        break;
      }
      case 'rock': {
        // One displaced icosphere, flat-shaded: a boulder, not three spheres.
        parts.push({ mesh: native('Rock', 'rock', { size: 1.15, detail: 1, seed: 91 }), pos: [0, 0.42, 0] });
        break;
      }
      case 'tree': {
        // Trunk + canopy clumps come from the C++ generator, so every tree is
        // gnarled and unique rather than three stacked spheres.
        parts.push({ mesh: native('Tree', 'tree', { size: 4.2, detail: 1, seed: 12345 }), pos: [0, 0, 0] });
        break;
      }
      case 'pineTree': {
        parts.push({ mesh: cyl('Trunk', 1.6, 0.14, 0.22, 8), pos: [0, 0.8, 0] });
        parts.push({ mesh: poly('Foliage', 1.5, 0, 1.7, 8), pos: [0, 1.75, 0] });
        parts.push({ mesh: poly('Foliage', 1.3, 0, 1.4, 8), pos: [0, 2.55, 0] });
        parts.push({ mesh: poly('Foliage', 1.0, 0, 1.05, 8), pos: [0, 3.3, 0] });
        break;
      }
      case 'bush': {
        // Clumps are baked into one mesh by the generator (and never sink below
        // y = 0, so bushes sit on the ground instead of floating).
        parts.push({ mesh: native('Bush', 'bush', { size: 1.15, detail: 1, seed: 404 }), pos: [0, 0, 0] });
        break;
      }
      case 'house': {
        parts.push({ mesh: box('Walls', 3.2, 2.2, 2.8), pos: [0, 1.1, 0] });
        const roof = poly('Roof', 1.15, 0, 4.4, 4);
        roof.rotation.y = Math.PI / 4;
        parts.push({ mesh: roof, pos: [0, 2.78, 0] });
        parts.push({ mesh: box('Door', 0.75, 1.35, 0.08), pos: [0.7, 0.68, 1.42] });
        parts.push({ mesh: box('Window', 0.65, 0.6, 0.08), pos: [-0.8, 1.45, 1.42] });
        parts.push({ mesh: box('Chimney', 0.4, 1.0, 0.4), pos: [1.0, 3.1, -0.6] });
        break;
      }
      case 'arch': {
        parts.push({ mesh: box('Pier', 0.5, 2.6, 0.5), pos: [-1.25, 1.3, 0] });
        parts.push({ mesh: box('Pier', 0.5, 2.6, 0.5), pos: [1.25, 1.3, 0] });
        parts.push({ mesh: box('Lintel', 3.1, 0.42, 0.5), pos: [0, 2.81, 0] });
        break;
      }
      case 'pillar': {
        parts.push({ mesh: cyl('Shaft', 2.6, 0.52, 0.52, 16), pos: [0, 1.3, 0] });
        parts.push({ mesh: box('Base', 0.86, 0.16, 0.86), pos: [0, 0.08, 0] });
        parts.push({ mesh: box('Capital', 0.86, 0.16, 0.86), pos: [0, 2.68, 0] });
        break;
      }
      case 'fence': {
        for (let i = 0; i < 6; i++) {
          parts.push({ mesh: box('Post', 0.12, 1.0, 0.12), pos: [-1.5 + i * 0.6, 0.5, 0] });
        }
        parts.push({ mesh: box('Rail', 3.1, 0.09, 0.08), pos: [0, 0.72, 0] });
        parts.push({ mesh: box('Rail', 3.1, 0.09, 0.08), pos: [0, 0.34, 0] });
        break;
      }
      default:
        return null;
    }

    if (!parts.length) return null;
    // Compound props bring their own palette (wood, foliage, plaster…). An
    // implicit per-entity PBR material would repaint every part a single colour,
    // so only an explicitly assigned material (a shared material id the document
    // already knows) overrides the palette.
    const assigned = entity.material && this.materialCache.has(entity.material.id) ? entity.material : null;
    const entityMaterial = assigned ? this.getOrCreateMaterial(assigned) : null;
    /**
     * Resolves a palette part ("tree:Canopy") for this prop.
     *
     * The compound kind is the second half of the entity's primitive in some
     * call paths (`kind` may already be the signed name), so both spellings are
     * tried — a lookup that silently misses is exactly why generated trees used
     * to render as untextured white clumps.
     */
    const lookupMaterial = (name: string) => {
      const signed = name.includes(':') ? name : `${kind}:${name}`;
      const cfg = doc?.materials?.find((m) => m.name === signed || m.id === `prop_${signed.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`);
      return cfg ? this.getOrCreateMaterial(cfg) : null;
    };
    let root: Mesh | null = null;
    for (const part of parts) {
      if (part.pos) part.mesh.position.set(...part.pos);
      if (part.rot) part.mesh.rotation.set(...part.rot);
      if (part.scale) part.mesh.scaling.set(...part.scale);
      part.mesh.rotationQuaternion = null;
      if (entityMaterial) part.mesh.material = entityMaterial;
      if (!root) root = part.mesh;
      else part.mesh.parent = root;
    }
    // Signed part materials ("tree:Canopy") let props read as wood + foliage
    // without shipping texture assets. The entity material still wins when the
    // user assigns one, so the inspector behaves exactly like a plain mesh.
    if (!entityMaterial) {
      for (const part of parts) {
        const signed = (part.mesh.name.split('_')[0] || '').trim();
        const mat = lookupMaterial(signed);
        if (mat) part.mesh.material = mat;
      }
      // Generated meshes carry their own material palette (bark + foliage) and
      // would otherwise render as untextured white geometry.
      for (const part of parts) {
        const partNames = (part.mesh.metadata as { nexoParts?: string[] } | undefined)?.nexoParts;
        if (!partNames?.length) continue;
        const mats = partNames.map((n) => lookupMaterial(n)).filter((m): m is NonNullable<typeof m> => !!m);
        if (!mats.length) {
          // No palette for this generator yet: fall back to the prop's own
          // signed material so a generated mesh is never plain white.
          const fallback = lookupMaterial(`${kind}:Body`) ?? lookupMaterial('rock:Rock');
          if (fallback && part.mesh.subMeshes?.length) {
            part.mesh.material = fallback;
            part.mesh.subMeshes.forEach((sm) => {
              sm.materialIndex = 0;
            });
          }
          continue;
        }
        if (mats.length === 1 || !part.mesh.subMeshes?.length) {
          part.mesh.material = mats[0];
          part.mesh.subMeshes?.forEach((sm) => {
            sm.materialIndex = 0;
          });
          continue;
        }
        // Multi-material: one slot per part, in the order the generator marked.
        part.mesh.subMeshes?.forEach((sm, i) => {
          sm.materialIndex = Math.min(i, mats.length - 1);
        });
        const multi = new MultiMaterial(`${part.mesh.name}_mat`, scene);
        multi.subMaterials = mats;
        part.mesh.material = multi;
      }
    }
    // The first part is the pivot: everything else hangs off it, so the entity
    // transform (position/rotation/scale) applies to the whole prop.
    return root;
  }

  /** Terrain is rebuilt from the entity's heightmap (row-major 0..1). */
  buildTerrain(entity: Entity): Mesh | null {
    const t = entity.terrain;
    if (!t) return null;
    const n = t.subdivisions + 1;
    const positions: number[] = [];
    const indices: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const half = t.size / 2;
    const step = t.size / t.subdivisions;
    const maxHeight = t.size * 0.18;

    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const h = t.heights[z * n + x] ?? 0;
        positions.push(-half + x * step, h * maxHeight, -half + z * step);
        uvs.push(x / t.subdivisions, z / t.subdivisions);
        normals.push(0, 1, 0);
      }
    }
    for (let z = 0; z < t.subdivisions; z++) {
      for (let x = 0; x < t.subdivisions; x++) {
        const i = z * n + x;
        indices.push(i, i + 1, i + n, i + 1, i + n + 1, i + n);
      }
    }
    const mesh = new Mesh(`mesh_${entity.id}`, this.scene);
    const vertexData = new VertexData();
    vertexData.positions = positions;
    vertexData.indices = indices;
    vertexData.normals = normals;
    vertexData.uvs = uvs;
    vertexData.applyToMesh(mesh, true);
    return mesh;
  }

  private buildLight(entity: Entity, node: TransformNode): Light | null {
    const cfg = entity.light ?? {
      enabled: true,
      type: 'directional' as const,
      color: [1, 1, 1] as [number, number, number],
      intensity: 1,
      range: 20,
      angle: Math.PI / 4,
      penumbra: 0.2,
      castShadow: true,
      shadowMapSize: 1024,
      bias: 0.001,
    };
    const lightName = `light_${entity.id}`;
    let light: Light;
    if (cfg.type === 'directional') {
      const l = new DirectionalLight(lightName, new Vector3(0, -1, 0), this.scene);
      l.position = node.position.clone();
      light = l;
    } else if (cfg.type === 'point') {
      light = new PointLight(lightName, node.position.clone(), this.scene);
    } else if (cfg.type === 'spot') {
      light = new SpotLight(lightName, node.position.clone(), new Vector3(0, -1, 0), cfg.angle, cfg.penumbra, this.scene);
    } else {
      light = new HemisphericLight(lightName, new Vector3(0, 1, 0), this.scene);
    }
    return light;
  }

  private buildParticles(entity: Entity): ParticleSystem | null {
    const p = entity.particles;
    if (!p) return null;
    try {
      const ps = new ParticleSystem(`ps_${entity.id}`, Math.min(6000, p.capacity), this.scene);
      ps.particleTexture = new Texture(ParticleDot(), this.scene);
      ps.emitter = new Vector3(...entity.transform.position);
      ps.color1 = new Color4(p.color1[0], p.color1[1], p.color1[2], 1);
      ps.color2 = new Color4(p.color2[0], p.color2[1], p.color2[2], 0.6);
      ps.colorDead = new Color4(p.color2[0], p.color2[1], p.color2[2], 0);
      ps.minSize = p.minSize;
      ps.maxSize = p.maxSize;
      ps.minLifeTime = p.minLifeTime;
      ps.maxLifeTime = p.maxLifeTime;
      ps.emitRate = p.emitRate;
      ps.gravity = new Vector3(...p.gravity);
      ps.direction1 = new Vector3(-p.direction[0], p.direction[1], -p.direction[2]);
      ps.direction2 = new Vector3(...p.direction);
      ps.minEmitPower = p.speed * 0.6;
      ps.maxEmitPower = p.speed * 1.4;
      ps.blendMode = ParticleSystem.BLENDMODE_ADD;
      ps.start();
      return ps;
    } catch (err) {
      console.warn('[nexo] particle system failed', err);
      return null;
    }
  }

  private applyEntity(handle: EntityHandles, entity: Entity, doc: ProjectDocument) {
    const kind = entity.mesh.primitive;

    // Parenting + transform.
    const parentHandle = entity.parentId ? this.handles.get(entity.parentId) : undefined;
    handle.node.parent = parentHandle ? parentHandle.node : null;
    applyTransform(handle.node, entity);
    handle.node.setEnabled(entity.visible && entity.transform.enabled);

    // A model whose source URL changed (asset re-imported) must reload its GLB.
    if (kind === 'model' && entity.mesh.modelUrl && entity.mesh.modelUrl !== handle.modelUrl) {
      handle.modelUrl = entity.mesh.modelUrl;
      void this.loadModelInto(entity, handle.node, handle);
    }

    // Mesh flags + material.
    if (handle.mesh) {
      const mesh = handle.mesh;
      mesh.visibility = entity.visible ? 1 : 0;
      mesh.isPickable = true;
      mesh.receiveShadows = entity.mesh.receiveShadow;
      mesh.renderingGroupId = 1;
      mesh.alwaysSelectAsActiveMesh = !this.sys.settings.renderer.frustumCulling;
      if (entity.mesh.segments && kind !== 'box' && kind !== 'ground' && kind !== 'water' && kind !== 'terrain' && kind !== 'plane') {
        // Segmentation changes require a rebuild; handled by the caller when needed.
      }
      if (entity.material) {
        const mat = this.getOrCreateMaterial(entity.material);
        if (mesh.material !== mat) mesh.material = mat;
      }
      handle.material = mesh.material as PBRMaterial | StandardMaterial | undefined;

      // Group children (compound prop parts, GLB model parts) must inherit the
      // same render group and shadow flags as the pivot. Left at the default
      // group 0 they are drawn *before* the sky dome at group 0 and painted over
      // — a house lost its roof, a tree its canopy, with every mesh reporting
      // "visible" the whole time.
      for (const child of handle.node.getChildMeshes(false)) {
        if (child === mesh) continue;
        child.renderingGroupId = 1;
        child.isPickable = true;
        child.visibility = entity.visible ? 1 : 0;
        child.receiveShadows = entity.mesh.receiveShadow;
        child.alwaysSelectAsActiveMesh = !this.sys.settings.renderer.frustumCulling;
      }
    }

    // Water is owned by WaterSystem: real per-pixel reflection + refraction,
    // shader waves and the CPU buoyancy sampler that keeps physics in sync.
    if (kind === 'water' && handle.mesh) {
      const entry = this.sys.water?.ensure(entity);
      if (entry) handle.mesh.material = entry.material;
    }

    // Light application. Entity-owned lights get their own Babylon light;
    // rig-adopted lights (Sun / Sky Fill) push their transform onto the rig.
    if (handle.light) {
      applyLight(handle.light, entity, handle.node);
      this.sys.lighting?.syncFromScene();
    } else if (this.isRigLightEntity(entity)) {
      this.applyRigLightTransform(entity);
    }

    // Particles.
    if (handle.particles && entity.particles) {
      const ps = handle.particles;
      const p = entity.particles;
      const enabled = entity.particles.enabled && entity.visible;
      if (enabled && !ps.isStarted()) ps.start();
      if (!enabled && ps.isStarted()) ps.stop();
      ps.emitRate = p.emitRate;
      if (ps.emitter instanceof Vector3) ps.emitter.set(...entity.transform.position);
      ps.minSize = p.minSize;
      ps.maxSize = p.maxSize;
      ps.minLifeTime = p.minLifeTime;
      ps.maxLifeTime = p.maxLifeTime;
      ps.gravity = new Vector3(...p.gravity);
      ps.color1 = new Color4(p.color1[0], p.color1[1], p.color1[2], 1);
      ps.color2 = new Color4(p.color2[0], p.color2[1], p.color2[2], 0.6);
    }

    void doc;
  }

  /** PBR material per document material id (shared instances). */
  getOrCreateMaterial(cfg: MaterialComponent): PBRMaterial | StandardMaterial {
    const existing = this.materialCache.get(cfg.id);
    const mat = existing instanceof PBRMaterial ? existing : new PBRMaterial(`mat_${cfg.id}`, this.scene);
    if (existing && !(existing instanceof PBRMaterial)) existing.dispose();
    this.materialCache.set(cfg.id, mat);

    mat.albedoColor = new Color3(...cfg.baseColor);
    mat.metallic = cfg.metallic;
    mat.roughness = cfg.roughness;
    mat.emissiveColor = new Color3(
      cfg.emissive[0] * cfg.emissiveIntensity,
      cfg.emissive[1] * cfg.emissiveIntensity,
      cfg.emissive[2] * cfg.emissiveIntensity,
    );
    mat.alpha = cfg.opacity;
    mat.transparencyMode =
      cfg.alphaMode === 'OPAQUE' ? PBRMaterial.PBRMATERIAL_OPAQUE
      : cfg.alphaMode === 'MASK' ? PBRMaterial.PBRMATERIAL_ALPHATEST
      : PBRMaterial.PBRMATERIAL_ALPHABLEND;
    mat.wireframe = cfg.wireframe;
    mat.environmentIntensity = 1;
    mat.usePhysicalLightFalloff = true;
    mat.backFaceCulling = cfg.alphaMode === 'OPAQUE';

    // Texture slots.
    for (const slot of ['albedo', 'normal', 'orm', 'emissive', 'metallicRoughness'] as TextureSlot[]) {
      const assetId = cfg.textures[slot];
      const tex = assetId ? this.getTexture(assetId, cfg.uvScale) : null;
      switch (slot) {
        case 'albedo':
          mat.albedoTexture = tex;
          if (tex && mat.albedoTexture) mat.albedoTexture.hasAlpha = cfg.alphaMode !== 'OPAQUE';
          break;
        case 'normal':
          mat.bumpTexture = tex;
          if (tex && mat.bumpTexture) {
            mat.bumpTexture.level = cfg.bumpStrength;
            mat.bumpTexture.coordinatesIndex = 1;
          }
          break;
        case 'orm':
          mat.metallicTexture = tex;
          if (tex) {
            mat.useAmbientOcclusionFromMetallicTextureRed = true;
            mat.useRoughnessFromMetallicTextureGreen = true;
            mat.useMetallnessFromMetallicTextureBlue = true;
          }
          break;
        case 'emissive':
          mat.emissiveTexture = tex;
          break;
        case 'metallicRoughness':
          mat.metallicTexture = tex;
          break;
      }
    }

    // Parallax / normal-mapped displacement on PBR (real implementation).
    if (cfg.parallaxScale > 0 && mat.bumpTexture) {
      mat.useParallax = true;
      mat.useParallaxOcclusion = true;
      mat.parallaxScaleBias = cfg.parallaxScale * 0.05;
    } else {
      mat.useParallax = false;
    }

    // Clear-coat sheen for metals keeps chrome readable without HDR maps.
    mat.enableSpecularAntiAliasing = true;
    return mat;
  }

  private getTexture(assetId: string, uvScale: [number, number]): Texture | null {
    const cached = this.textureCache.get(assetId);
    if (cached) {
      cached.uScale = uvScale[0];
      cached.vScale = uvScale[1];
      return cached;
    }
    const record = this.sys.settings.assets?.find((a) => a.id === assetId);
    const url = record?.url;
    if (!url) return null;
    try {
      const tex = new Texture(url, this.scene, false, false);
      tex.uScale = uvScale[0];
      tex.vScale = uvScale[1];
      const max = this.sys.settings.renderer.maxTextureSize;
      tex.updateSamplingMode(Texture.TRILINEAR_SAMPLINGMODE);
      tex.anisotropicFilteringLevel = 4;
      tex.metadata = { maxTextureSize: max };
      this.textureCache.set(assetId, tex);
      return tex;
    } catch (err) {
      console.warn('[nexo] texture load failed', url, err);
      return null;
    }
  }

  /**
   * Every renderable mesh belonging to an entity or any of its descendants.
   * Needed because an empty parent ("Tree") has no mesh of its own while all of
   * the visible geometry hangs off its children.
   */
  descendantMeshes(entityId: string): Mesh[] {
    const doc = this.doc;
    if (!doc) return [];
    const ids = new Set<string>([entityId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const entity of doc.entities) {
        if (entity.parentId && ids.has(entity.parentId) && !ids.has(entity.id)) {
          ids.add(entity.id);
          changed = true;
        }
      }
    }
    const out: Mesh[] = [];
    for (const id of ids) {
      const handle = this.handles.get(id);
      if (!handle) continue;
      // Compound props: every part is a separate mesh under the entity node, and
      // the pivot is one of those parts — so collect once, never twice.
      if (handle.mesh?.metadata?.compoundParts || this.doc?.entities.find((e) => e.id === id)?.mesh.compound) {
        for (const child of handle.node.getChildMeshes(false)) {
          if (child instanceof Mesh && !child.isDisposed() && !out.includes(child)) out.push(child);
        }
        if (handle.mesh && !handle.mesh.isDisposed() && !out.includes(handle.mesh)) out.push(handle.mesh);
        continue;
      }
      if (handle?.mesh && !handle.mesh.isDisposed()) out.push(handle.mesh);
      // GLB content lives under a child node rather than in `handle.mesh`.
      if (handle?.modelNode) {
        for (const child of handle.modelNode.getChildMeshes(false)) {
          if (child instanceof Mesh) out.push(child);
        }
      }
    }
    return out;
  }

  /** Grid material used by the editor ground overlay (not part of exports). */
  createEditorGrid(size = 80): Mesh {
    const grid = MeshBuilder.CreateGround('__nexo_grid', { width: size, height: size }, this.scene);
    const mat = new GridMaterial('__nexo_gridmat', this.scene);
    mat.majorUnitFrequency = 10;
    mat.minorUnitVisibility = 0.32;
    mat.gridRatio = 1;
    mat.mainColor = new Color3(0.055, 0.062, 0.075);
    mat.lineColor = new Color3(0.24, 0.27, 0.33);
    mat.opacity = 0.96;
    mat.backFaceCulling = false;
    grid.material = mat;
    grid.position.y = 0.002;
    grid.isPickable = false;
    grid.renderingGroupId = 0;
    return grid;
  }

  /** Foliage instancing: one source mesh + N thin instances (GPU instancing). */
  applyFoliage(
    id: string,
    items: { position: [number, number, number]; scale: number; rotation: number }[],
  ) {
    const mesh = this.handles.get(id)?.mesh;
    if (!mesh) return;
    const buffer = new Float32Array(items.length * 16);
    items.forEach((item, i) => {
      const matrix = Matrix.Compose(
        new Vector3(item.scale, item.scale, item.scale),
        Quaternion.RotationYawPitchRoll(item.rotation, 0, 0),
        new Vector3(item.position[0], item.position[1], item.position[2]),
      );
      matrix.copyToArray(buffer, i * 16);
    });
    mesh.thinInstanceSetBuffer('matrix', buffer, 16, true);
    mesh.thinInstanceRefreshBoundingInfo(true);
  }

  /** Removes all thin instances (used when foliage is cleared). */
  clearFoliage(id: string) {
    const mesh = this.handles.get(id)?.mesh;
    mesh?.thinInstanceSetBuffer('matrix', null, 16, false);
  }

  private disposeHandle(handle: EntityHandles) {
    try {
      handle.particles?.dispose();
      handle.light?.dispose();
      handle.mesh?.dispose();
      handle.node.dispose();
    } catch (err) {
      console.warn('[nexo] dispose warning', err);
    }
  }

  /** Full teardown — disposes every handle, material and texture. */
  dispose() {
    for (const handle of this.handles.values()) this.disposeHandle(handle);
    this.handles.clear();
    for (const mat of this.materialCache.values()) {
      try {
        mat.dispose(true);
      } catch {
        /* non fatal */
      }
    }
    this.materialCache.clear();
    for (const tex of this.textureCache.values()) tex.dispose();
    this.textureCache.clear();
  }
}

// --- helpers ---------------------------------------------------------------

function isGeometryKind(kind: string): boolean {
  return ['box', 'sphere', 'cylinder', 'plane', 'torus', 'cone', 'capsule', 'disc', 'ground', 'water', 'terrain', 'boxCollider', 'model',
    'wedge', 'hexagon', 'staircase', 'torusKnot', 'tube', 'pyramid',
    'rock', 'tree', 'pineTree', 'bush', 'house', 'arch', 'pillar', 'fence'].includes(kind);
}

function applyTransform(node: TransformNode, entity: Entity) {
  const t = entity.transform;
  node.position.set(t.position[0], t.position[1], t.position[2]);
  node.rotation.set(t.rotation[0], t.rotation[1], t.rotation[2]);
  node.scaling.set(t.scale[0], t.scale[1], t.scale[2]);
}

function applyLight(light: Light, entity: Entity, node: TransformNode) {
  const cfg = entity.light;
  if (!cfg) return;
  light.setEnabled(cfg.enabled && entity.visible);
  light.intensity = cfg.intensity;
  light.diffuse = new Color3(cfg.color[0], cfg.color[1], cfg.color[2]);
  light.specular = new Color3(cfg.color[0], cfg.color[1], cfg.color[2]);

  if (light instanceof DirectionalLight) {
    light.position.set(entity.transform.position[0], entity.transform.position[1], entity.transform.position[2]);
    // Direction derived from the node euler rotation (light points down -Y locally).
    const forward = Vector3.TransformNormal(
      new Vector3(0, -1, 0),
      Matrix.RotationYawPitchRoll(
        entity.transform.rotation[1],
        entity.transform.rotation[0],
        entity.transform.rotation[2],
      ),
    );
    light.direction.copyFrom(forward);
  } else if (light instanceof PointLight) {
    light.position.set(entity.transform.position[0], entity.transform.position[1], entity.transform.position[2]);
    light.range = cfg.range;
  } else if (light instanceof SpotLight) {
    light.position.set(entity.transform.position[0], entity.transform.position[1], entity.transform.position[2]);
    light.range = cfg.range;
    light.angle = cfg.angle;
    light.exponent = 2;
    light.innerAngle = cfg.angle * (1 - cfg.penumbra);
  } else if (light instanceof HemisphericLight) {
    light.groundColor = new Color3(cfg.color[0] * 0.3, cfg.color[1] * 0.3, cfg.color[2] * 0.35);
  }
  void node;
}

function orderEntities(entities: Entity[]): Entity[] {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const out: Entity[] = [];
  const visited = new Set<string>();
  const visit = (e: Entity) => {
    if (visited.has(e.id)) return;
    visited.add(e.id);
    if (e.parentId && byId.has(e.parentId)) visit(byId.get(e.parentId)!);
    out.push(e);
  };
  for (const e of entities) visit(e);
  return out;
}

let particleDotCache: string | null = null;
function ParticleDot(): string {
  if (particleDotCache) return particleDotCache;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  particleDotCache = c.toDataURL();
  return particleDotCache;
}

let waterNormalCache: string | null = null;
function WaterNormalTexture(): string {
  if (waterNormalCache) return waterNormalCache;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Crossed sine wavelets produce a convincing tileable normal map.
      const fx = x / size;
      const fy = y / size;
      const dx =
        Math.cos(fx * Math.PI * 8) * 0.5 + Math.cos((fx + fy) * Math.PI * 12) * 0.28 + Math.cos(fy * Math.PI * 5) * 0.22;
      const dy =
        Math.sin(fy * Math.PI * 7) * 0.5 + Math.sin((fx - fy) * Math.PI * 10) * 0.3 + Math.sin(fx * Math.PI * 6) * 0.2;
      const i = (y * size + x) * 4;
      img.data[i] = clampByte(128 + dx * 52);
      img.data[i + 1] = clampByte(128 + dy * 52);
      img.data[i + 2] = 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  waterNormalCache = c.toDataURL();
  return waterNormalCache;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}
