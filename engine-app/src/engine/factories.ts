import { uid } from './ids';
import { fbm } from './math';
import type {
  Entity,
  EnvironmentSettings,
  MaterialComponent,
  PhysicsSettings,
  PrimitiveKind,
  ProjectDocument,
  RendererSettings,
  Vec3,
} from './types';

export const DEFAULT_MATERIAL_ID = 'mat_default';

export function makeMaterial(
  name = 'Material',
  overrides: Partial<MaterialComponent> = {},
): MaterialComponent {
  return {
    enabled: true,
    id: uid('mat'),
    name,
    baseColor: [0.72, 0.74, 0.78],
    metallic: 0.1,
    roughness: 0.45,
    emissive: [0, 0, 0],
    emissiveIntensity: 0,
    opacity: 1,
    alphaMode: 'OPAQUE',
    textures: {},
    uvScale: [1, 1],
    bumpStrength: 1,
    parallaxScale: 0,
    wireframe: false,
    ...overrides,
  };
}

export const DEFAULT_MATERIAL: MaterialComponent = {
  ...makeMaterial('Default PBR'),
  id: DEFAULT_MATERIAL_ID,
};

const UNIT_HEIGHT: Record<PrimitiveKind, boolean> = {
  box: true,
  sphere: true,
  cylinder: true,
  plane: false,
  torus: true,
  cone: true,
  capsule: true,
  disc: false,
  ground: false,
  empty: false,
  boxCollider: false,
  directionalLight: false,
  pointLight: false,
  spotLight: false,
  hemisphericLight: false,
  camera: false,
  water: false,
  terrain: false,
  particleSystem: false,
  character: false,
  model: false,
  wedge: true,
  hexagon: true,
  staircase: false,
  torusKnot: true,
  tube: true,
  pyramid: true,
  rock: true,
  tree: false,
  pineTree: false,
  bush: true,
  house: false,
  arch: false,
  pillar: true,
  fence: false,
};

const LABELS: Record<PrimitiveKind, string> = {
  box: 'Box',
  sphere: 'Sphere',
  cylinder: 'Cylinder',
  plane: 'Plane',
  torus: 'Torus',
  cone: 'Cone',
  capsule: 'Capsule',
  disc: 'Disc',
  ground: 'Ground',
  empty: 'Empty',
  boxCollider: 'Box Collider',
  directionalLight: 'Directional Light',
  pointLight: 'Point Light',
  spotLight: 'Spot Light',
  hemisphericLight: 'Ambient Light',
  camera: 'Camera',
  water: 'Water',
  terrain: 'Terrain',
  particleSystem: 'Particles',
  character: 'Character',
  model: 'Model',
  wedge: 'Wedge',
  hexagon: 'Hexagon',
  staircase: 'Staircase',
  torusKnot: 'Torus Knot',
  tube: 'Tube',
  pyramid: 'Pyramid',
  rock: 'Rock',
  tree: 'Tree',
  pineTree: 'Pine Tree',
  bush: 'Bush',
  house: 'House',
  arch: 'Arch',
  pillar: 'Pillar',
  fence: 'Fence',
};

export function primitiveLabel(kind: PrimitiveKind): string {
  return LABELS[kind];
}

/** Kinds authored as a group of primitives instead of one Babylon mesh. */
export const COMPOUND_KINDS = new Set<PrimitiveKind>([
  'staircase', 'rock', 'tree', 'pineTree', 'bush', 'house', 'arch', 'pillar', 'fence',
]);

const MESH_KINDS = new Set<PrimitiveKind>([
  'box', 'sphere', 'cylinder', 'plane', 'torus', 'cone', 'capsule', 'disc', 'ground', 'water', 'terrain', 'model',
  'wedge', 'hexagon', 'staircase', 'torusKnot', 'tube', 'pyramid',
  'rock', 'tree', 'pineTree', 'bush', 'house', 'arch', 'pillar', 'fence',
]);

/** Model entities work like a renderer too (they draw geometry once a GLB loads). */
export function isDrawableKind(kind: PrimitiveKind): boolean {
  return MESH_KINDS.has(kind);
}

const LIGHT_KINDS = new Set<PrimitiveKind>([
  'directionalLight', 'pointLight', 'spotLight', 'hemisphericLight',
]);

export function isMeshKind(kind: PrimitiveKind): boolean {
  return MESH_KINDS.has(kind);
}

export function isLightKind(kind: PrimitiveKind): boolean {
  return LIGHT_KINDS.has(kind);
}

/** Creates a fully-formed entity for the given primitive kind. */
export function createEntity(
  kind: PrimitiveKind,
  overrides: Partial<Entity> = {},
): Entity {
  const id = overrides.id ?? uid('ent');
  const entity: Entity = {
    id,
    name: overrides.name ?? LABELS[kind],
    parentId: overrides.parentId ?? null,
    expanded: true,
    visible: true,
    locked: false,
    tags: overrides.tags ?? [],
    transform: {
      enabled: true,
      position: [0, UNIT_HEIGHT[kind] ? 0.5 : 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      ...(overrides.transform ?? {}),
    },
    mesh: {
      enabled: isMeshKind(kind),
      primitive: kind,
      ...(COMPOUND_KINDS.has(kind) ? { compound: true } : {}),
      castShadow: isMeshKind(kind),
      receiveShadow: isMeshKind(kind),
      segments: kind === 'sphere' ? 32 : undefined,
      ...(overrides.mesh ?? {}),
    },
    // Compound props bring their own signed palette, so they do not get an
    // implicit per-entity material (which would repaint every part flat).
    material:
      MESH_KINDS.has(kind) && !COMPOUND_KINDS.has(kind)
        ? { ...makeMaterial(LABELS[kind]) }
        : undefined,
    scripts: overrides.scripts ?? [],
  };

  if (isLightKind(kind)) {
    const type =
      kind === 'directionalLight' ? 'directional'
      : kind === 'pointLight' ? 'point'
      : kind === 'spotLight' ? 'spot'
      : 'hemispheric';
    entity.light = {
      enabled: true,
      type,
      color: [1, 0.98, 0.94],
      intensity: type === 'directional' ? 3.2 : 60,
      range: 24,
      angle: Math.PI / 4,
      penumbra: 0.25,
      castShadow: type !== 'hemispheric',
      shadowMapSize: 2048,
      bias: 0.0008,
      ...(overrides.light ?? {}),
    };
    if (type === 'directional') entity.transform.position = [12, 16, 8];
  }

  if (kind === 'character') {
    entity.physics = {
      enabled: true,
      bodyType: 'dynamic',
      shape: 'capsule',
      mass: 78,
      friction: 0.6,
      restitution: 0,
      linearDamping: 0.05,
      angularDamping: 0.5,
      gravityScale: 1,
      halfExtents: [0.35, 0.9, 0.35],
      isTrigger: false,
      lockRotation: true,
      character: {
        speed: 6,
        jumpVelocity: 7.5,
        sprintMultiplier: 1.8,
        eyeHeight: 1.65,
        slopeLimit: 45,
        controller: 'thirdPerson',
      },
      ...(overrides.physics ?? {}),
    };
  }

  if (kind === 'boxCollider') {
    entity.physics = {
      enabled: true,
      bodyType: 'fixed',
      shape: 'box',
      mass: 0,
      friction: 0.6,
      restitution: 0,
      linearDamping: 0,
      angularDamping: 0,
      gravityScale: 1,
      halfExtents: [1, 0.05, 1],
      isTrigger: true,
      lockRotation: false,
      ...(overrides.physics ?? {}),
    };
    entity.transform.position = [0, 0.05, 0];
  }

  if (kind === 'water') {
    // Sits just above the default ground so a new water body is immediately
    // visible instead of hiding underneath the floor plane.
    entity.transform.position = [0, 0.06, 0];
    entity.mesh.castShadow = false;
    entity.water = {
      enabled: true,
      waveHeight: 0.16,
      waveLength: 11,
      windForce: 9,
      waveSpeed: 0.9,
      color: [0.04, 0.26, 0.32],
      color2: [0.05, 0.38, 0.44],
      transparency: 0.76,
      depth: 3.4,
      segments: 96,
      buoyancy: true,
      density: 1000,
      drag: 2.6,
      ripples: true,
      underwaterColor: [0.02, 0.13, 0.17],
      ...(overrides.water ?? {}),
    };
  }

  if (kind === 'terrain') {
    entity.transform.position = [0, 0, 0];
    entity.terrain = {
      enabled: true,
      size: 200,
      subdivisions: 128,
      heights: generateTerrainHeights(128, 200),
      ...(overrides.terrain ?? {}),
    };
  }

  if (kind === 'particleSystem') {
    entity.particles = {
      enabled: true,
      capacity: 2000,
      color1: [1, 0.7, 0.25],
      color2: [1, 0.2, 0.05],
      emitRate: 300,
      minLifeTime: 0.4,
      maxLifeTime: 1.4,
      minSize: 0.05,
      maxSize: 0.22,
      gravity: [0, -3, 0],
      direction: [0, 1, 0],
      speed: 2.6,
      ...(overrides.particles ?? {}),
    };
    entity.transform.position = [0, 0.2, 0];
  }

  // Keep an implicit per-entity material out of the material *list*: the id is
  // unique per entity, so registering it would leave one orphan material in the
  // inspector for every object ever created. Assigned/shared materials (present
  // in `doc.materials`) still override the palette in SceneSync.
  return { ...entity, ...overrides };
}

/** Procedural heightmap (row-major, normalised 0..1) for the terrain editor. */
export function generateTerrainHeights(subdivisions: number, _size: number): number[] {
  const n = subdivisions + 1;
  const heights = new Array<number>(n * n);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const u = x / n;
      const v = z / n;
      const base = fbm(u * 5, v * 5, 5);
      const ridge = Math.pow(fbm(u * 2.5 + 12, v * 2.5 + 5, 3), 1.8);
      const value = base * 0.7 + ridge * 0.45;
      // Flatten the middle so the default scene has a usable spawn plateau.
      const dist = Math.hypot(u - 0.5, v - 0.5) * 2;
      const plateau = dist < 0.22 ? 0.28 : 1;
      heights[z * n + x] = Math.min(1, Math.max(0, value * plateau));
    }
  }
  return heights;
}

export const DEFAULT_ENVIRONMENT: EnvironmentSettings = {
  ssao: true,
  ssaoStrength: 0.9,
  ssr: true,
  ssrStrength: 0.85,
  bloom: true,
  // Bloom has to sit above the sky radiance, otherwise the whole frame glows.
  bloomThreshold: 1.45,
  bloomWeight: 0.16,
  bloomKernel: 64,
  toneMapping: 'ACES',
  // ACES + a physical sun means the exposure is the camera's aperture, not a
  // brightness fudge. 1.05 lands a sunny noon at roughly 18% mid-grey.
  exposure: 1.05,
  contrast: 1.08,
  saturation: 1.06,
  colorGrading: true,
  colorTint: [1, 1, 1],
  depthOfField: false,
  dofFocalLength: 50,
  dofAperture: 2.8,
  dofFocusDistance: 18,
  fxaa: true,
  taa: false,
  sharpen: true,
  volumetricFog: true,
  fogDensity: 0.0035,
  fogColor: [0.62, 0.71, 0.84],
  fogHeightFalloff: 0.12,
  shadowQuality: 2048,
  skybox: 'noon',
  timeOfDay: 9.4,
  dayNightCycle: false,
  dayNightSpeed: 1,
  weather: 'clear',
  weatherIntensity: 0.28,
  windStrength: 0.35,
  waterEnabled: true,
  atmosphericSky: true,
  sunKelvin: 5900,
  sunLux: 108000,
  sunAnchor: true,
  sunAzimuth: 132,
  sunElevation: 46,
  hdrEnvironment: true,
  autoExposure: true,
};

export const DEFAULT_PHYSICS: PhysicsSettings = {
  gravity: [0, -9.81, 0],
  substeps: 1,
  fixedTimestep: 1 / 60,
  enableCCD: true,
};

export const DEFAULT_RENDERER: RendererSettings = {
  mode: 'auto',
  quality: 'high',
  resolutionScale: 1,
  dynamicResolution: true,
  targetFps: 60,
  frustumCulling: true,
  occlusionCulling: true,
  instancing: true,
  lodBias: 1,
  textureStreaming: true,
  maxTextureSize: 4096,
  shadowsEnabled: true,
  backgroundSuspension: true,
  antialiasing: true,
};

export interface SceneBlueprint {
  entities: Entity[];
  environment?: Partial<EnvironmentSettings>;
}

/** A small, hand-authored "designed" default scene. */
export function createStarterScene(): SceneBlueprint {
  const root = createEntity('empty', {
    id: 'root_world',
    name: 'World',
    transform: { enabled: true, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  });

  // A simple, sculpted tropical island surrounded by a wide ocean. The terrain
  // mesh sinks below sea level at its edges, so the waterline hides the boundary
  // and the view reads as a continuous horizon instead of a square floor.
  const subdivisions = 64;
  const islandHeights: number[] = [];
  for (let z = 0; z <= subdivisions; z++) {
    for (let x = 0; x <= subdivisions; x++) {
      const nx = (x / subdivisions - 0.5) * 2;
      const nz = (z / subdivisions - 0.5) * 2;
      const r = Math.hypot(nx, nz);
      const mound = r < 0.15 ? 0.095 : Math.max(0, 0.095 * (1 - (r - 0.15) / 0.21));
      const softVariation = Math.sin(x * 0.37) * Math.sin(z * 0.29) * 0.0018;
      islandHeights.push(Math.max(0, mound + (mound > 0 ? softVariation : 0)));
    }
  }
  const ground = createEntity('terrain', {
    id: 'ent_ground',
    name: 'Island · shoreline',
    parentId: root.id,
    transform: { enabled: true, position: [0, -0.9, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    terrain: { enabled: true, size: 220, subdivisions, heights: islandHeights },
    material: makeMaterial('Coastal grass & sand', {
      id: 'mat_ground',
      baseColor: [0.31, 0.34, 0.22],
      roughness: 0.94,
      metallic: 0,
      uvScale: [8, 8],
    }),
  });
  ground.physics = {
    enabled: true, bodyType: 'fixed', shape: 'trimesh', mass: 0, friction: 0.86,
    restitution: 0, linearDamping: 0, angularDamping: 0, gravityScale: 1,
    halfExtents: [55, 2, 55], isTrigger: false, lockRotation: false,
  };
  const ocean = createEntity('water', {
    id: 'ent_ocean', name: 'Open ocean', parentId: root.id,
    transform: { enabled: true, position: [0, 0.02, 0], rotation: [0, 0, 0], scale: [5, 1, 5] },
    water: {
      enabled: true, waveHeight: 0.09, waveLength: 28, waveSpeed: 0.46, windForce: 5.5,
      color: [0.012, 0.12, 0.19], color2: [0.05, 0.33, 0.42], transparency: 0.9,
      depth: 14, segments: 160, buoyancy: true, density: 1025, drag: 2.8,
      ripples: true, underwaterColor: [0.004, 0.055, 0.095],
    },
  });
  ocean.physics = { enabled: true, bodyType: 'fixed', shape: 'box', mass: 0, friction: 0.1, restitution: 0, linearDamping: 0, angularDamping: 0, gravityScale: 1, halfExtents: [500, 0.03, 500], isTrigger: true, lockRotation: false };

  const blockA = createEntity('box', {
    name: 'Chrome Block',
    parentId: root.id,
    transform: { enabled: true, position: [-3.2, 0.75, 2.4], rotation: [0, 0.5, 0], scale: [1.5, 1.5, 1.5] },
    // Brushed steel rather than a mirror: at 96² the IBL probe has no
    // high-frequency detail, and a perfectly smooth chrome ball just reads as
    // flat white. 0.3 roughness gives it a gradient to catch.
    material: makeMaterial('Brushed Steel', {
      baseColor: [0.78, 0.8, 0.84],
      metallic: 1,
      roughness: 0.3,
    }),
  });
  blockA.physics = dynamicBox([1.5, 1.5, 1.5]);

  const blockB = createEntity('sphere', {
    name: 'Ceramic Sphere',
    parentId: root.id,
    transform: { enabled: true, position: [0.4, 0.9, 1.2], rotation: [0, 0, 0], scale: [0.9, 0.9, 0.9] },
    material: makeMaterial('Ceramic Terracotta', {
      baseColor: [0.66, 0.31, 0.2],
      metallic: 0.04,
      roughness: 0.24,
    }),
  });
  blockB.physics = dynamicBox([0.9, 0.9, 0.9]);
  blockB.physics.shape = 'sphere';

  const emissive = createEntity('torus', {
    name: 'Emissive Ring',
    parentId: root.id,
    transform: { enabled: true, position: [4.2, 1.6, -0.6], rotation: [Math.PI / 2.4, 0, 0.2], scale: [1, 1, 1] },
    material: makeMaterial('Neon Amber', {
      baseColor: [0.05, 0.05, 0.06],
      metallic: 0.2,
      roughness: 0.35,
      emissive: [1, 0.52, 0.12],
      emissiveIntensity: 3.4,
    }),
  });

  const pedestal = createEntity('cylinder', {
    name: 'Pedestal',
    parentId: root.id,
    transform: { enabled: true, position: [4.2, 0.28, -0.6], rotation: [0, 0, 0], scale: [1.1, 0.55, 1.1] },
    material: makeMaterial('Stone', {
      baseColor: [0.4, 0.39, 0.37],
      roughness: 0.8,
      metallic: 0.02,
    }),
  });
  pedestal.physics = { ...dynamicBox([1.1, 0.28, 1.1]), bodyType: 'fixed' };

  // The starter scene is an open-air stage: no backdrop wall, so the sky,
  // the sun and the aerial perspective are actually visible the moment the
  // editor boots. That is the whole point of a physically-lit renderer.

  const sun = createEntity('directionalLight', {
    id: 'ent_sun',
    name: 'Sun',
    parentId: root.id,
    tags: ['rig-light'],
    transform: { enabled: true, position: [14, 18, 9], rotation: [1.05, -0.7, 0], scale: [1, 1, 1] },
    light: {
      enabled: true,
      type: 'directional',
      color: [1, 0.95, 0.86],
      intensity: 2.4,
      range: 60,
      angle: Math.PI / 3.2,
      penumbra: 0.3,
      castShadow: true,
      shadowMapSize: 2048,
      bias: 0.0006,
    },
  });

  const fill = createEntity('hemisphericLight', {
    id: 'ent_ambient',
    name: 'Sky Fill',
    parentId: root.id,
    tags: ['rig-light'],
    transform: { enabled: true, position: [0, 20, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    light: {
      enabled: true,
      type: 'hemispheric',
      color: [0.55, 0.66, 0.86],
      intensity: 0.32,
      range: 100,
      angle: 0,
      penumbra: 0,
      castShadow: false,
      shadowMapSize: 1024,
      bias: 0,
    },
  });

  const camera = createEntity('camera', {
    id: 'ent_maincamera',
    name: 'Main Camera',
    parentId: root.id,
    transform: { enabled: true, position: [0, 2.2, 8], rotation: [0, 0, 0], scale: [1, 1, 1] },
  });

  return {
    entities: [root, ground, ocean, sun, fill, camera],
    environment: {
      skybox: 'noon', timeOfDay: 16.15, dayNightCycle: false, weather: 'clear',
      weatherIntensity: 0.08, windStrength: 0.34, fogDensity: 0.0018,
      fogColor: [0.72, 0.81, 0.91], atmosphericSky: true, hdrEnvironment: true,
      waterEnabled: true, sunKelvin: 5750, sunLux: 105000,
      toneMapping: 'ACES', exposure: 0.98, ssao: true, ssr: true, bloom: true,
    },
  };
}

function dynamicBox(half: Vec3) {
  return {
    enabled: true,
    bodyType: 'dynamic' as const,
    shape: 'box' as const,
    mass: Math.max(1, half[0] * half[1] * half[2] * 8),
    friction: 0.7,
    restitution: 0.15,
    linearDamping: 0.04,
    angularDamping: 0.08,
    gravityScale: 1,
    halfExtents: half,
    isTrigger: false,
    lockRotation: false,
  };
}


/**
 * Material pack for the compound props.
 *
 * Names are signed `<kind>:<Part>` and resolved by `SceneSync.buildCompound`, so
 * a tree is wood + foliage out of the box while staying a *single* entity in the
 * outliner. Users can still override the whole prop through the inspector.
 */
export const PROP_MATERIALS: MaterialComponent[] = [
  propMaterial('tree:Trunk', '#6b4f37', 0.0, 0.92),
  propMaterial('tree:Canopy', '#4d7a44', 0.0, 0.86),
  propMaterial('pineTree:Trunk', '#5b4230', 0.0, 0.92),
  propMaterial('pineTree:Foliage', '#2f5c3f', 0.0, 0.9),
  propMaterial('bush:Bush', '#466b3c', 0.0, 0.88),
  propMaterial('rock:Rock', '#6f7176', 0.02, 0.78),
  propMaterial('rock:Rock shard', '#65676c', 0.02, 0.8),
  propMaterial('house:Walls', '#cfc8bb', 0.0, 0.82),
  propMaterial('house:Roof', '#6d4a3c', 0.0, 0.74),
  propMaterial('house:Door', '#4a3728', 0.0, 0.7),
  propMaterial('house:Window', '#8fb3c6', 0.35, 0.18),
  propMaterial('house:Chimney', '#8d6a55', 0.0, 0.86),
  propMaterial('arch:Pier', '#c9c3b6', 0.0, 0.8),
  propMaterial('arch:Lintel', '#bdb6a8', 0.0, 0.8),
  propMaterial('pillar:Shaft', '#cdc7bb', 0.0, 0.72),
  propMaterial('pillar:Base', '#b8b2a6', 0.0, 0.8),
  propMaterial('pillar:Capital', '#b8b2a6', 0.0, 0.8),
  propMaterial('fence:Post', '#7a6448', 0.0, 0.86),
  propMaterial('fence:Rail', '#706043', 0.0, 0.86),
  propMaterial('staircase:Step', '#a9a49a', 0.0, 0.8),
];

function propMaterial(name: string, color: string, metallic: number, roughness: number): MaterialComponent {
  const hex = color.replace('#', '');
  const base: [number, number, number] = [
    parseInt(hex.slice(0, 2), 16) / 255,
    parseInt(hex.slice(2, 4), 16) / 255,
    parseInt(hex.slice(4, 6), 16) / 255,
  ];
  // `getOrCreateMaterial` prefixes Babylon names with `mat_`, so keep the id free
  // of that prefix to avoid `mat_mat_…` in the material list.
  return makeMaterial(name, { id: `prop_${name.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`, baseColor: base, metallic, roughness });
}

export function createProjectDocument(
  name = 'Untitled Project',
  blueprint: SceneBlueprint = createStarterScene(),
): ProjectDocument {
  const now = Date.now();
  return {
    schema: 1,
    id: uid('prj'),
    name,
    description: 'A Nexo Engine project.',
    createdAt: now,
    updatedAt: now,
    entities: blueprint.entities,
    environment: { ...DEFAULT_ENVIRONMENT, ...(blueprint.environment ?? {}) },
    physics: { ...DEFAULT_PHYSICS },
    renderer: { ...DEFAULT_RENDERER },
    game: {
      inputActions: [
        { id: 'ia_move', name: 'Move', keys: ['W', 'A', 'S', 'D'], mouseButtons: [], gamepadButtons: [], axis: 'axis2d', deadzone: 0.15 },
        { id: 'ia_jump', name: 'Jump', keys: ['Space'], mouseButtons: [], gamepadButtons: [0], axis: 'button', deadzone: 0.15 },
        { id: 'ia_sprint', name: 'Sprint', keys: ['Shift'], mouseButtons: [], gamepadButtons: [1], axis: 'button', deadzone: 0.15 },
        { id: 'ia_interact', name: 'Interact', keys: ['E'], mouseButtons: [0], gamepadButtons: [2], axis: 'button', deadzone: 0.15 },
      ],
      uiScreens: [
        {
          id: 'ui_hud',
          name: 'HUD',
          elements: [
            { id: 'ui_title', kind: 'label', text: 'NEXO', x: 24, y: 24, width: 260, height: 32, color: '#e8ecf4', fontSize: 22, anchor: 'topLeft' },
            { id: 'ui_hint', kind: 'label', text: 'WASD to move · Space to jump · Esc to release', x: 24, y: 60, width: 420, height: 20, color: '#a9adb5', fontSize: 13, anchor: 'topLeft' },
          ],
        },
      ],
    },
    animations: [],
    materials: [
      DEFAULT_MATERIAL,
      // Prop parts that the starter scene does not need are still registered so
      // a prop added later (or by the AI) has its palette without a migration.
      ...PROP_MATERIALS,
    ],
    shaderGraphs: [],
    assets: [],
    chunkSize: 200,
    editor: {
      cameraPosition: [8.6, 3.6, 11.4],
      cameraTarget: [0.2, 1.9, -1.2],
      activeTool: 'move',
    },
  };
}
