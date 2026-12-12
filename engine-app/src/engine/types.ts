/**
 * Nexo Engine — core scene document types.
 *
 * The scene document is a plain, serialisable description of a world. The
 * runtime (Babylon.js) is a *projection* of this document: every mutation
 * flows through the document store so that undo/redo, autosave, cloud sync,
 * multi-selection and agent automation all observe a single source of truth.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // x, y, z, w
export type Color3 = [number, number, number];

export type PrimitiveKind =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'plane'
  | 'torus'
  | 'cone'
  | 'capsule'
  | 'disc'
  | 'ground'
  | 'empty'
  | 'boxCollider'
  | 'directionalLight'
  | 'pointLight'
  | 'spotLight'
  | 'hemisphericLight'
  | 'camera'
  | 'water'
  | 'terrain'
  | 'particleSystem'
  | 'character'
  | 'model'
  // --- extension pack (parametric shapes + settlement props) ---------------
  | 'wedge'
  | 'hexagon'
  | 'staircase'
  | 'torusKnot'
  | 'tube'
  | 'pyramid'
  | 'rock'
  | 'tree'
  | 'pineTree'
  | 'bush'
  | 'house'
  | 'arch'
  | 'pillar'
  | 'fence';

/** Runtime list of every creatable primitive kind (kept in sync with the union above). */
export const PRIMITIVE_KINDS = [
  'box', 'sphere', 'cylinder', 'plane', 'torus', 'cone', 'capsule', 'disc',
  'ground', 'empty', 'boxCollider', 'directionalLight', 'pointLight',
  'spotLight', 'hemisphericLight', 'camera', 'water', 'terrain',
  'particleSystem', 'character', 'model',
  'wedge', 'hexagon', 'staircase', 'torusKnot', 'tube', 'pyramid',
  'rock', 'tree', 'pineTree', 'bush', 'house', 'arch', 'pillar', 'fence',
] as const satisfies readonly PrimitiveKind[];

export type LightType = 'directional' | 'point' | 'spot' | 'hemispheric';

export interface TransformComponent {
  enabled: boolean;
  position: Vec3;
  rotation: Vec3; // euler radians (x, y, z)
  scale: Vec3;
  /** Optional pivot in local space used by rotate/scale gizmos. */
  pivot?: Vec3;
}

export interface MeshRendererComponent {
  enabled: boolean;
  primitive: PrimitiveKind;
  castShadow: boolean;
  receiveShadow: boolean;
  /** Procedural mesh parameters (rings, tessellation, size…). */
  segments?: number;
  /** When true the mesh is instanced at render time for GPU instancing. */
  instanced?: boolean;
  /**
   * For `primitive: 'model'` — where the GLB comes from. Rendered at runtime by
   * the GLTF loader (Blender-generated assets land here).
   */
  modelUrl?: string;
  /** Original file name of an imported model, shown in the inspector. */
  modelName?: string;
  /**
   * Compound props (tree, house, rock…) are built from several primitives. When
   * true the node carries its own built-in parts and is not a plain primitive,
   * which is what the inspector, the AI digest and the verifier look at.
   */
  compound?: boolean;
}

export type TextureSlot =
  | 'albedo'
  | 'normal'
  | 'orm'
  | 'emissive'
  | 'metallicRoughness';

export interface MaterialComponent {
  enabled: boolean;
  /** Stable id, materials are shared between meshes. */
  id: string;
  name: string;
  baseColor: Color3;
  metallic: number;
  roughness: number;
  emissive: Color3;
  emissiveIntensity: number;
  opacity: number;
  alphaMode: 'OPAQUE' | 'BLEND' | 'MASK';
  /** Texture asset ids per slot. */
  textures: Partial<Record<TextureSlot, string>>;
  /** UV tiling per texture slot. */
  uvScale: [number, number];
  /** Parallax / bump strength for the normal map. */
  bumpStrength: number;
  parallaxScale: number;
  wireframe: boolean;
  /** Optional shader-graph document id used instead of the PBR values. */
  shaderGraphId?: string;
}

export type ColliderShape = 'box' | 'sphere' | 'capsule' | 'cylinder' | 'trimesh' | 'none';

export interface PhysicsComponent {
  enabled: boolean;
  bodyType: 'dynamic' | 'fixed' | 'kinematic';
  shape: ColliderShape;
  mass: number;
  friction: number;
  restitution: number;
  linearDamping: number;
  angularDamping: number;
  gravityScale: number;
  /** Collider half-extents, only relevant for box shapes. */
  halfExtents: Vec3;
  isTrigger: boolean;
  lockRotation: boolean;
  /** Character controller tuning. */
  character?: {
    speed: number;
    jumpVelocity: number;
    sprintMultiplier: number;
    eyeHeight: number;
    slopeLimit: number;
    controller: 'firstPerson' | 'thirdPerson' | 'orbit' | 'none';
  };
}

export interface LightComponent {
  enabled: boolean;
  type: LightType;
  color: Color3;
  intensity: number;
  range: number;
  angle: number;
  penumbra: number;
  castShadow: boolean;
  shadowMapSize: number;
  bias: number;
}

export type ScriptEvent =
  | 'start'
  | 'update'
  | 'keydown'
  | 'collision'
  | 'trigger'
  | 'click'
  | 'custom';

export interface ScriptComponent {
  enabled: boolean;
  id: string;
  name: string;
  language: 'typescript';
  source: string;
  events: ScriptEvent[];
  /** Exposed, inspector-editable parameters. */
  parameters: Record<string, number | string | boolean>;
}

export interface AudioComponent {
  enabled: boolean;
  assetId?: string;
  volume: number;
  loop: boolean;
  autoplay: boolean;
  spatial: boolean;
  maxDistance: number;
}

export interface ParticleComponent {
  enabled: boolean;
  capacity: number;
  color1: Color3;
  color2: Color3;
  emitRate: number;
  minLifeTime: number;
  maxLifeTime: number;
  minSize: number;
  maxSize: number;
  gravity: Vec3;
  direction: Vec3;
  speed: number;
}

export interface WaterComponent {
  enabled: boolean;
  /** Wave crest height in metres (the renderer and the buoyancy sim share it). */
  waveHeight: number;
  waveLength: number;
  windForce: number;
  waveSpeed: number;
  color: Color3;
  /** Water colour seen at grazing angles (reflection side of the Fresnel). */
  color2?: Color3;
  transparency: number;
  /** Surface tessellation — drives both the shader waves and float accuracy. */
  segments?: number;
  /** Metres of visible depth before the deep colour saturates. */
  depth?: number;
  /** Underwater fog colour, blended into a camera placed below the surface. */
  underwaterColor?: Color3;
  /** Ripple rings spawned when a rigid body enters the water. */
  ripples?: boolean;
  /** Simple buoyancy: bodies with mass below `density` float, heavier sink. */
  buoyancy?: boolean;
  /** kg per m³ of displaced volume. 1000 = fresh water. */
  density?: number;
  /** Linear drag applied to submerged bodies. */
  drag?: number;
}

export interface TerrainComponent {
  enabled: boolean;
  size: number;
  subdivisions: number;
  /** Heightmap stored as a flat normalised array (row-major). */
  heights: number[];
  materialId?: string;
}

export interface Entity {
  id: string;
  name: string;
  parentId: string | null;
  /** Collapsed state in the hierarchy tree. */
  expanded: boolean;
  visible: boolean;
  locked: boolean;
  tags: string[];
  transform: TransformComponent;
  mesh: MeshRendererComponent;
  material?: MaterialComponent;
  physics?: PhysicsComponent;
  light?: LightComponent;
  scripts: ScriptComponent[];
  audio?: AudioComponent;
  particles?: ParticleComponent;
  water?: WaterComponent;
  terrain?: TerrainComponent;
}

export interface EnvironmentSettings {
  /** Hi-Z / screen-space ambient occlusion. */
  ssao: boolean;
  ssaoStrength: number;
  ssr: boolean;
  ssrStrength: number;
  bloom: boolean;
  bloomThreshold: number;
  bloomWeight: number;
  bloomKernel: number;
  toneMapping: 'ACES' | 'NEUTRAL' | 'REINHARD' | 'AGX';
  exposure: number;
  contrast: number;
  saturation: number;
  colorGrading: boolean;
  colorTint: Color3;
  depthOfField: boolean;
  dofFocalLength: number;
  dofAperture: number;
  dofFocusDistance: number;
  fxaa: boolean;
  taa: boolean;
  sharpen: boolean;
  volumetricFog: boolean;
  fogDensity: number;
  fogColor: Color3;
  fogHeightFalloff: number;
  shadowQuality: 1024 | 2048 | 4096;
  skybox: 'studio' | 'sunset' | 'night' | 'noon' | 'void';
  /** 0..24 hour of day. Drives sun position and sky tint. */
  timeOfDay: number;
  dayNightCycle: boolean;
  dayNightSpeed: number;
  weather: 'clear' | 'cloudy' | 'rain' | 'snow' | 'fog' | 'storm';
  weatherIntensity: number;
  windStrength: number;
  waterEnabled: boolean;
  /** Procedural atmospheric scattering dome (Rayleigh + Mie) instead of the gradient box. */
  atmosphericSky: boolean;
  /** Physical sun: colour temperature in kelvin + luminance in lux. */
  sunKelvin: number;
  sunLux: number;
  /** Sun azimuth/elevation override in degrees. When `sunAnchor` is false the sun follows `timeOfDay`. */
  sunAnchor: boolean;
  sunAzimuth: number;
  sunElevation: number;
  /** Bakes the sky into a real HDR environment probe for image-based lighting. */
  hdrEnvironment: boolean;
  /** Auto-exposure adaptation, like a physical camera. */
  autoExposure: boolean;
  /**
   * The sky dome is painted from a reference photo (data URL) instead of the
   * procedural atmosphere.
   *
   * A photo rebuilt as 3D geometry alone never looks like the photo — the sky,
   * the light direction and the distant haze carry most of the recognition. When
   * this holds an image, the atmosphere sky is replaced by that image mapped onto
   * the inside of the dome, and the photo's own horizon band covers the seam with
   * the rebuilt terrain. Empty string = procedural sky (the normal case).
   */
  skyImage?: string;
}

/** A one-click lighting look: sun, sky, IBL and post-processing tuned together. */
export interface LightingPreset {
  id: string;
  name: string;
  hint: string;
  patch: Partial<EnvironmentSettings>;
}

export interface PhysicsSettings {
  gravity: Vec3;
  substeps: number;
  fixedTimestep: number;
  enableCCD: boolean;
}

export interface RendererSettings {
  mode: 'auto' | 'webgpu' | 'webgl2';
  quality: 'low' | 'medium' | 'high' | 'ultra';
  resolutionScale: number;
  dynamicResolution: boolean;
  targetFps: number;
  frustumCulling: boolean;
  occlusionCulling: boolean;
  instancing: boolean;
  lodBias: number;
  textureStreaming: boolean;
  maxTextureSize: 1024 | 2048 | 4096 | 8192;
  shadowsEnabled: boolean;
  backgroundSuspension: boolean;
  antialiasing: boolean;
}

export interface InputAction {
  id: string;
  name: string;
  keys: string[];
  mouseButtons: number[];
  gamepadButtons: number[];
  axis: 'button' | 'axis2d';
  deadzone: number;
}

export interface GameSettings {
  inputActions: InputAction[];
  uiScreens: UIScreen[];
  /**
   * A self-contained HTML game the user uploaded (`*.html`, scripts and styles
   * inside one file). The source lives in the document so it survives save,
   * reload, the share link and the export zip — the HTML *is* the game.
   */
  htmlGame?: {
    id: string;
    name: string;
    source: string;
    size: number;
    openedAt: number;
    runs: number;
  };
}

export interface UIScreen {
  id: string;
  name: string;
  elements: UIElement[];
}

export interface UIElement {
  id: string;
  kind: 'label' | 'button' | 'image' | 'progressBar' | 'panel';
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  fontSize: number;
  anchor: 'topLeft' | 'center' | 'bottomCenter';
  action?: string;
}

/** Node graph for the visual material editor. */
export interface ShaderNode {
  id: string;
  type:
    | 'pbrOutput'
    | 'color'
    | 'float'
    | 'vec3'
    | 'texture'
    | 'uv'
    | 'multiply'
    | 'add'
    | 'lerp'
    | 'noise'
    | 'fresnel'
    | 'normalMap';
  label: string;
  x: number;
  y: number;
  value?: Color3;
  scalar?: number;
  textureId?: string;
}

export interface ShaderEdge {
  id: string;
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
}

export interface ShaderGraph {
  id: string;
  name: string;
  nodes: ShaderNode[];
  edges: ShaderEdge[];
  updatedAt: number;
}

export interface AssetRecord {
  id: string;
  name: string;
  kind: 'model' | 'texture' | 'audio' | 'shader' | 'material' | 'script' | 'hdr' | 'data';
  mime: string;
  size: number;
  /** IndexedDB key of the blob holding the payload. */
  blobKey?: string;
  /** Object/cloud URL once committed to cloud storage. */
  url?: string;
  createdAt: number;
  thumbnail?: string;
  tags: string[];
  /** Epoch ms when the asset was last accessed (LRU eviction). */
  lastUsed?: number;
}

export interface TimelineTrack {
  id: string;
  entityId: string;
  property: string;
  keyframes: Keyframe[];
  color: string;
}

export interface Keyframe {
  id: string;
  time: number;
  value: number;
  easing: 'linear' | 'easeIn' | 'easeOut' | 'step';
}

export interface AnimationClip {
  id: string;
  name: string;
  duration: number;
  tracks: TimelineTrack[];
  loop: boolean;
}

export interface ProjectDocument {
  schema: 1;
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  entities: Entity[];
  environment: EnvironmentSettings;
  physics: PhysicsSettings;
  renderer: RendererSettings;
  game: GameSettings;
  animations: AnimationClip[];
  materials: MaterialComponent[];
  shaderGraphs: ShaderGraph[];
  assets: AssetRecord[];
  /** World streaming chunk size in metres (large world support). */
  chunkSize: number;
  /** Editor metadata (camera pose etc). */
  editor: {
    cameraPosition: Vec3;
    cameraTarget: Vec3;
    activeTool: EditorTool;
  };
}

export type EditorTool = 'select' | 'move' | 'rotate' | 'scale' | 'terrain' | 'paint' | 'foliage';

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  entityCount: number;
  thumbnail?: string;
  version: number;
}

export interface ProjectVersion {
  version: number;
  createdAt: number;
  label: string;
  size: number;
  /** Snapshot of the document (gzip-compressed in IndexedDB). */
  doc?: ProjectDocument;
}

/** Roles available to a workspace member or agent grant. */
export type WorkspaceRole = 'owner' | 'editor' | 'viewer' | 'agent';

export interface Workspace {
  id: string;
  name: string;
  ownerId: string;
  plan: 'free' | 'studio';
  createdAt: number;
  members: WorkspaceMember[];
}

export interface WorkspaceMember {
  userId: string;
  email: string;
  role: WorkspaceRole;
  addedAt: number;
}

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  /** PBKDF2 derived key hash, never the raw password. */
  passwordHash: string;
  salt: string;
  iterations: number;
  createdAt: number;
  workspaceIds: string[];
  avatarHue: number;
  /** Identity provider that created the account ("email", "google", …). */
  provider?: string;
  /** Google profile picture, when the provider supplies one. */
  avatarUrl?: string;
  lastSignInAt?: number;
}

export interface SessionRecord {
  token: string;
  userId: string;
  workspaceId: string;
  createdAt: number;
  expiresAt: number;
  remember: boolean;
}

/** Least-privilege, temporary grant issued to an external AI browser agent. */
export interface AgentGrant {
  id: string;
  label: string;
  token: string;
  workspaceId: string;
  projectId: string | null;
  /** e.g. ["scene:read", "scene:write", "project:export"] */
  scopes: AgentScope[];
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  /** Destructive actions always require an explicit confirmation step. */
  requireConfirmation: boolean;
}

export type AgentScope =
  | 'scene:read'
  | 'scene:write'
  | 'project:read'
  | 'project:write'
  | 'project:export'
  | 'assets:read'
  | 'assets:write'
  | 'build:run';

export interface AgentRequestLog {
  id: string;
  at: number;
  grantId: string;
  action: string;
  status: 'allowed' | 'denied' | 'pending-confirmation' | 'confirmed' | 'rejected';
  detail: string;
}

export type BuildTarget = 'html5' | 'windows' | 'android';

export interface BuildJob {
  id: string;
  projectId: string;
  target: BuildTarget;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'unsupported';
  progress: number;
  message: string;
  createdAt: number;
  finishedAt?: number;
  artifactUrl?: string;
  artifactName?: string;
  log: string[];
}

export type ConsoleLevel = 'log' | 'info' | 'warn' | 'error';

export interface ConsoleEntry {
  id: string;
  at: number;
  level: ConsoleLevel;
  source: string;
  message: string;
}

/** Per-frame metrics surfaced by the profiler panel. */
export interface PerformanceSample {
  at: number;
  fps: number;
  frameMs: number;
  cpuMs: number;
  gpuMs: number;
  drawCalls: number;
  triangles: number;
  activeMeshes: number;
  instances: number;
  textures: number;
  heapMB: number;
  geometries: number;
  resolutionScale: number;
}
