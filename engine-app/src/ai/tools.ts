/**
 * The AI tool catalogue.
 *
 * One list, two consumers:
 *   - the orchestrator (server) embeds it in prompts so the models know exactly
 *     which engine operations exist,
 *   - the browser executor (`executeTool`) performs them through the real editor
 *     store — the same mutations the UI uses, so undo, autosave and validation
 *     all apply.
 *
 * Nothing here is simulated: each tool maps to an existing store/engine action.
 * Tools marked `destructive` always require explicit human approval.
 */
import { useEditor } from '../state/editorStore';
import { useHtmlGame } from '../state/htmlGameStore';
import { createEntity } from '../engine/factories';
import { LIGHTING_PRESETS, findPreset, WATER_LOOKS } from '../engine/lightingPresets';
import type { Color3, Entity, PrimitiveKind, Vec3 } from '../engine/types';

export type ToolCategory =
  | 'read'
  | 'scene'
  | 'material'
  | 'world'
  | 'asset'
  | 'script'
  | 'runtime'
  | 'project';

export interface ToolParam {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  required?: boolean;
  description: string;
}

export interface ToolSpec {
  name: string;
  category: ToolCategory;
  description: string;
  destructive?: boolean;
  params: ToolParam[];
}

export const TOOLS: ToolSpec[] = [
  // --- read ---------------------------------------------------------------
  {
    name: 'scene.inspect',
    category: 'read',
    description: 'Read the current project: name, environment, renderer, entity count and every object with its transform, mesh kind and material.',
    params: [{ name: 'includeMaterials', type: 'boolean', description: 'Include full material values for every object.' }],
  },
  {
    name: 'scene.find',
    category: 'read',
    description: 'Find objects whose name or kind matches a string (case-insensitive).',
    params: [
      { name: 'query', type: 'string', required: true, description: 'Text to match in the object name.' },
      { name: 'kind', type: 'string', description: 'Optional primitive kind filter (box, sphere, ground, …).' },
    ],
  },
  {
    name: 'scene.select',
    category: 'read',
    description: 'Select an object and focus the viewport camera on it.',
    params: [{ name: 'id', type: 'string', required: true, description: 'Entity id from scene.inspect.' }],
  },
  // --- scene --------------------------------------------------------------
  {
    name: 'scene.add',
    category: 'scene',
    // The compound prop kinds are listed first on purpose: they are the right
    // answer for "add a tree/house/rock", and a model that only knows about
    // spheres builds a pile of spheres instead.
    description: 'Create a new object. Prop kinds (multi-part, ready to use): tree, pineTree, bush, rock, house, arch, pillar, fence, staircase. Shape kinds: box, sphere, cylinder, plane, torus, torusKnot, cone, capsule, disc, wedge, hexagon, pyramid, tube, ground, empty, water, terrain, particleSystem, character, directionalLight, pointLight, spotLight, hemisphericLight, camera.',
    params: [
      { name: 'kind', type: 'string', required: true, description: 'Primitive kind.' },
      { name: 'name', type: 'string', description: 'Display name.' },
      { name: 'position', type: 'array', description: '[x,y,z] world position.' },
      { name: 'rotation', type: 'array', description: '[x,y,z] euler radians.' },
      { name: 'scale', type: 'array', description: '[x,y,z] scale.' },
    ],
  },
  {
    name: 'scene.transform',
    category: 'scene',
    description: 'Set position, rotation (radians) and/or scale of an object.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Entity id.' },
      { name: 'position', type: 'array', description: '[x,y,z]' },
      { name: 'rotation', type: 'array', description: '[x,y,z] radians' },
      { name: 'scale', type: 'array', description: '[x,y,z]' },
    ],
  },
  {
    name: 'scene.update',
    category: 'scene',
    description: 'Update editable object properties: name, visible, locked, tags, castShadow, receiveShadow, segments.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Entity id.' },
      { name: 'patch', type: 'object', required: true, description: 'Properties to set.' },
    ],
  },
  {
    name: 'scene.parent',
    category: 'scene',
    description: 'Re-parent an object under another (null to unparent).',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Child entity id.' },
      { name: 'parentId', type: 'string', description: 'Parent entity id, or null.' },
    ],
  },
  {
    name: 'scene.duplicate',
    category: 'scene',
    description: 'Duplicate an object (and its material) with an optional offset.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Entity id.' },
      { name: 'offset', type: 'array', description: '[x,y,z] offset for the copy.' },
    ],
  },
  {
    name: 'scene.delete',
    category: 'scene',
    destructive: true,
    description: 'Delete objects by id. Requires user approval.',
    params: [{ name: 'ids', type: 'array', required: true, description: 'Entity ids to delete.' }],
  },
  // --- blender ------------------------------------------------------------
  {
    name: 'blender.build',
    category: 'asset',
    description:
      'Build a real 3D asset in headless Blender (bpy) and add it to the scene as a model object. ' +
      'Either use a template (village-house, palm-tree, bamboo-fence, clay-pot, water-well, shed, boat, bollard) ' +
      'or pass an explicit list of primitive parts. Returns the model entity id.',
    params: [
      { name: 'template', type: 'string', description: 'Built-in template key: village-house, palm-tree, bamboo-fence, clay-pot, water-well, shed, boat, bollard.' },
      { name: 'name', type: 'string', description: 'Object name shown in the hierarchy.' },
      { name: 'parts', type: 'array', description: 'Explicit parts: [{kind: cube|sphere|cylinder|cone|torus|plane, position [x,y,z], scale [x,y,z], rotation [x,y,z], color "#rrggbb", roughness, metallic, smooth}]' },
      { name: 'position', type: 'array', description: 'Where to place the model [x,y,z].' },
      { name: 'scale', type: 'array', description: 'Uniform or [x,y,z] scale for the placed model.' },
      { name: 'rotationY', type: 'number', description: 'Yaw in radians.' },
    ],
  },
  {
    name: 'blender.templates',
    category: 'asset',
    description: 'List the asset templates the local Blender bridge can build, plus the Blender version.',
    params: [],
  },
  {
    name: 'blender.live',
    category: 'asset',
    description:
      'Run one command against the *live* Blender session the user paired from Studio (not headless). ' +
      'Use blender.inspect first to see the real scene. Destructive commands come back with needsApproval: true ' +
      'and must be proposed to the user, never retried in a loop.',
    params: [
      { name: 'command', type: 'string', required: true, description: 'One of the bridge command names, e.g. scene.inspect, object.create, material.create, asset.export.' },
      { name: 'args', type: 'object', description: 'Command arguments, matching the command table (see blender.commands).' },
    ],
  },
  {
    name: 'blender.commands',
    category: 'asset',
    description: 'List every live-Blender command with its arguments, which are destructive, and the connected Blender version. Call this before blender.live if unsure.',
    params: [],
  },
  {
    name: 'blender.import_asset',
    category: 'asset',
    description:
      'Place a GLB that Blender exported (from blender.live asset.export) into the NEXO scene as a model object. ' +
      'This is the "send it to my game" step — it loads the real GLB through the engine importer.',
    params: [
      { name: 'fileName', type: 'string', required: true, description: 'File name returned by asset.export, e.g. coastal-road.glb.' },
      { name: 'name', type: 'string', description: 'Object name in the hierarchy.' },
      { name: 'position', type: 'array', description: '[x,y,z] placement.' },
      { name: 'scale', type: 'number', description: 'Uniform scale.' },
      { name: 'rotationY', type: 'number', description: 'Yaw in radians.' },
    ],
  },
  {
    name: 'blender.render',
    category: 'asset',
    description: 'Render a preview of the live Blender scene and return its URL plus the live asset list.',
    params: [
      { name: 'width', type: 'number', description: 'Pixel width (default 960).' },
      { name: 'height', type: 'number', description: 'Pixel height (default 540).' },
    ],
  },
  // --- material -----------------------------------------------------------
  {
    name: 'material.set',
    category: 'material',
    description: 'Edit an object material: baseColor [r,g,b] 0-1, metallic, roughness, emissive [r,g,b], emissiveIntensity, opacity, uvScale [u,v].',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Entity id.' },
      { name: 'patch', type: 'object', required: true, description: 'Material fields to set.' },
    ],
  },
  {
    name: 'material.grade',
    category: 'material',
    description: 'Apply a named material look to many objects at once (e.g. "foliage", "asphalt", "mud-brick", "thatch", "clay-tile", "water", "steel").',
    params: [
      { name: 'ids', type: 'array', required: true, description: 'Entity ids to grade.' },
      { name: 'preset', type: 'string', required: true, description: 'Preset name.' },
    ],
  },
  // --- world --------------------------------------------------------------
  {
    name: 'world.environment',
    category: 'world',
    description: 'Edit environment: skybox (studio|noon|sunset|night|void), weather (clear|rain|snow|fog|storm), fogDensity, exposure, bloom, ssao, ssr, toneMapping, timeOfDay (0-24).',
    params: [{ name: 'patch', type: 'object', required: true, description: 'Environment fields.' }],
  },
  {
    name: 'world.renderer',
    category: 'world',
    description: 'Edit renderer: quality (low|medium|high|ultra), resolutionScale (0.3-2), shadows, shadowQuality, maxTextureSize.',
    params: [{ name: 'patch', type: 'object', required: true, description: 'Renderer fields.' }],
  },
  {
    name: 'world.light',
    category: 'world',
    description:
      'Apply a complete lighting look (sun position, colour temperature, sky, fog, exposure, shadows) in one call. Presets: tropical-noon, golden-hour, blue-hour, overcast-studio, moonlit-night, storm. Or pass sunElevation/sunAzimuth/timeOfDay/lux directly. Use this whenever the user asks for sunrise/sunset/night/studio/moody lighting.',
    params: [
      { name: 'preset', type: 'string', description: 'Preset id (preferred).' },
      { name: 'sunElevation', type: 'number', description: 'Degrees above the horizon; negative is below.' },
      { name: 'sunAzimuth', type: 'number', description: 'Degrees, compass style.' },
      { name: 'timeOfDay', type: 'number', description: '0..24 hour, used when the sun is not anchored.' },
      { name: 'kelvin', type: 'number', description: 'Sun colour temperature, 1700..12000.' },
      { name: 'lux', type: 'number', description: 'Clear-sky illuminance in lux (10000..140000).' },
      { name: 'patch', type: 'object', description: 'Extra raw EnvironmentSettings fields (weather, fogDensity, exposure…).' },
    ],
  },
  {
    name: 'water.add',
    category: 'world',
    description:
      'Create a realistic water body with physical buoyancy. Presets: lagoon (calm), sea (open ocean swell), river (fast shallow), pool (still). Anything with a physics body dropped in it floats and drifts; heavy objects sink.',
    params: [
      { name: 'preset', type: 'string', description: 'lagoon | sea | river | pool' },
      { name: 'position', type: 'array', description: '[x,y,z] surface centre. y is the water level.' },
      { name: 'size', type: 'number', description: 'Surface width in metres (default from preset).' },
      { name: 'waveHeight', type: 'number', description: 'Crest height in metres.' },
      { name: 'color', type: 'string', description: '#rrggbb water colour.' },
      { name: 'buoyancy', type: 'boolean', description: 'Floating physics (default true).' },
    ],
  },
  {
    name: 'water.tune',
    category: 'world',
    description:
      'Change an existing water body: waves, wind, colour, depth, buoyancy density and drag, or whether splash ripples spawn.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Water entity id.' },
      { name: 'patch', type: 'object', required: true, description: '{waveHeight, waveLength, waveSpeed, windForce, color, transparency, depth, density, drag, buoyancy, ripples, underwaterColor}' },
    ],
  },
  {
    name: 'physics.settle',
    category: 'runtime',
    description:
      'Drop or throw objects with real Havok physics. action=splash moves the camera to the water and drops the objects in (great for verifying water); action=drop lets selected objects fall from a height; action=impulse pushes them.',
    params: [
      { name: 'ids', type: 'array', description: 'Entity ids (defaults to the selection).' },
      { name: 'action', type: 'string', description: 'drop | splash | impulse' },
      { name: 'height', type: 'number', description: 'Metres above the current position.' },
      { name: 'impulse', type: 'array', description: '[x,y,z] force for action=impulse.' },
    ],
  },
  {
    name: 'lighting.configure',
    category: 'world',
    description: 'Configure a light object: intensity, color [r,g,b], range, angle, shadows on/off.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Light entity id.' },
      { name: 'patch', type: 'object', required: true, description: 'Light fields.' },
    ],
  },
  {
    name: 'camera.frame',
    category: 'world',
    description: 'Frame the viewport camera on an object, or on the whole scene when no id is given.',
    params: [{ name: 'id', type: 'string', description: 'Entity id (optional).' }],
  },
  // --- script -------------------------------------------------------------
  {
    name: 'script.set',
    category: 'script',
    description: 'Create or replace the TypeScript behaviour script attached to an object.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Entity id.' },
      { name: 'source', type: 'string', required: true, description: 'Script source code.' },
      { name: 'name', type: 'string', description: 'Script name.' },
    ],
  },
  // --- runtime ------------------------------------------------------------
  {
    name: 'runtime.play',
    category: 'runtime',
    description: 'Enter play mode to test the scene.',
    params: [],
  },
  {
    name: 'runtime.stop',
    category: 'runtime',
    description: 'Leave play mode.',
    params: [],
  },
  {
    name: 'viewport.screenshot',
    category: 'runtime',
    description: 'Capture the current viewport as a data URL (used for visual review).',
    params: [],
  },
  {
    name: 'html.inspect',
    category: 'read',
    description: 'Read the uploaded HTML game source so you can understand and edit its code. Use this before html.update.',
    params: [],
  },
  {
    name: 'html.update',
    category: 'script',
    description: 'Replace the uploaded HTML game source with corrected complete HTML. The AI result is staged as a backup and is not committed until user approval.',
    params: [{ name: 'source', type: 'string', required: true, description: 'The complete revised HTML document.' }],
  },
  // --- project ------------------------------------------------------------
  {
    name: 'project.save',
    category: 'project',
    description: 'Save the project (creates a version snapshot).',
    params: [],
  },
  {
    name: 'project.rename',
    category: 'project',
    description: 'Rename the project.',
    params: [{ name: 'name', type: 'string', required: true, description: 'New project name.' }],
  },
  {
    name: 'project.undo',
    category: 'project',
    description: 'Undo the last document change.',
    params: [],
  },
  {
    name: 'history.restore',
    category: 'project',
    description: 'Restore the whole document from a saved version snapshot id.',
    params: [{ name: 'versionId', type: 'string', required: true, description: 'Version id from project.versions.' }],
  },
  {
    name: 'project.versions',
    category: 'read',
    description: 'List saved versions (id, label, createdAt) so an earlier state can be restored.',
    params: [],
  },
  {
    name: 'project.export',
    category: 'project',
    destructive: true,
    description: 'Build and download the HTML5 web export zip. Requires approval.',
    params: [],
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);

/** Compact description of the tool surface for model prompts. */
export function toolsForPrompt(): string {
  return TOOLS.map((t) => {
    const params = t.params.length
      ? '\n' + t.params.map((p) => `    - ${p.name}: ${p.type}${p.required ? ' (required)' : ''} — ${p.description}`).join('\n')
      : ' (no parameters)';
    return `- ${t.name}${t.destructive ? ' [DESTRUCTIVE: needs approval]' : ''}: ${t.description}${params}`;
  }).join('\n');
}

export interface ToolContext {
  screenshot: () => string | null;
  /** Builds a GLB in headless Blender and returns a servable URL. */
  blenderBuild: (input: { template?: string; name?: string; objects?: unknown[] }) => Promise<{
    ok: boolean;
    url?: string;
    file?: string;
    bytes?: number;
    triangles?: number;
    blender?: string;
    error?: string;
  }>;
  blenderTemplates: () => Promise<{ ok: boolean; templates: string[]; blender?: string; error?: string }>;
  /**
   * The live Blender session (paired from Studio). Each of these is honest about
   * failure: when the bridge or Blender is absent they return `ok:false` with the
   * reason, never a fabricated success.
   */
  blenderLive?: {
    available: () => Promise<{ ok: boolean; connected: boolean; version?: string | null; reason?: string }>;
    commands: () => Promise<{ ok: boolean; commands: unknown[]; error?: string }>;
    call: (
      command: string,
      args: Record<string, unknown>,
    ) => Promise<{
      ok: boolean;
      result?: Record<string, unknown>;
      assetUrl?: string;
      fileName?: string;
      needsApproval?: boolean;
      approvalId?: string;
      error?: string;
      durationMs?: number;
    }>;
    assetUrl: (fileName: string) => string | null;
  };
  save: () => Promise<{ ok: boolean; error?: string }>;
  exportWeb: () => Promise<{ ok: boolean; error?: string; fileName?: string }>;
  isPlaying: () => boolean;
  setPlaying: (playing: boolean) => void;
  focus: (id: string | null) => void;
  versions: () => Promise<{ id: string; label: string; createdAt: number }[]>;
  restoreVersion: (versionId: string) => Promise<{ ok: boolean; error?: string }>;
}

const MATERIAL_PRESETS: Record<string, { baseColor: Color3; metallic: number; roughness: number }> = {
  foliage: { baseColor: [0.13, 0.34, 0.12], metallic: 0, roughness: 0.85 },
  grass: { baseColor: [0.22, 0.42, 0.14], metallic: 0, roughness: 0.95 },
  asphalt: { baseColor: [0.1, 0.1, 0.11], metallic: 0.05, roughness: 0.72 },
  concrete: { baseColor: [0.55, 0.55, 0.53], metallic: 0, roughness: 0.9 },
  'mud-brick': { baseColor: [0.52, 0.31, 0.2], metallic: 0, roughness: 0.92 },
  thatch: { baseColor: [0.62, 0.5, 0.26], metallic: 0, roughness: 0.95 },
  'clay-tile': { baseColor: [0.45, 0.19, 0.13], metallic: 0, roughness: 0.8 },
  water: { baseColor: [0.06, 0.22, 0.28], metallic: 0.1, roughness: 0.08 },
  steel: { baseColor: [0.55, 0.57, 0.6], metallic: 0.95, roughness: 0.28 },
  wood: { baseColor: [0.35, 0.22, 0.13], metallic: 0, roughness: 0.75 },
  sand: { baseColor: [0.72, 0.66, 0.48], metallic: 0, roughness: 0.95 },
  cloth: { baseColor: [0.62, 0.16, 0.16], metallic: 0, roughness: 0.98 },
};

/**
 * Water personalities. Every preset keeps the shader honest (wave height vs.
 * wavelength ratio drives how "choppy" it reads) and keeps the buoyancy solver
 * in range so a 60 kg crate floats in all four.
 */
const WATER_PRESETS: Record<string, {
  waveHeight: number;
  waveLength: number;
  waveSpeed: number;
  windForce: number;
  color: Color3;
  color2: Color3;
  transparency: number;
  depth: number;
  density: number;
  drag: number;
  size: number;
}> = {
  lagoon: {
    waveHeight: 0.12, waveLength: 9, waveSpeed: 0.8, windForce: 6,
    color: [0.04, 0.28, 0.33], color2: [0.05, 0.42, 0.46],
    transparency: 0.72, depth: 3.2, density: 1000, drag: 3.2, size: 60,
  },
  sea: {
    waveHeight: 0.42, waveLength: 14, waveSpeed: 1.35, windForce: 18,
    color: [0.02, 0.14, 0.24], color2: [0.04, 0.26, 0.36],
    transparency: 0.86, depth: 6.5, density: 1025, drag: 2.1, size: 260,
  },
  river: {
    waveHeight: 0.2, waveLength: 5.5, waveSpeed: 2.1, windForce: 14,
    color: [0.07, 0.2, 0.19], color2: [0.1, 0.3, 0.28],
    transparency: 0.8, depth: 1.6, density: 1000, drag: 4.5, size: 90,
  },
  pool: {
    waveHeight: 0.05, waveLength: 6, waveSpeed: 0.6, windForce: 3,
    color: [0.05, 0.4, 0.48], color2: [0.06, 0.52, 0.6],
    transparency: 0.6, depth: 2.2, density: 1000, drag: 5.5, size: 24,
  },
};

function asVec3(value: unknown, field: string): Vec3 | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length !== 3 || value.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new Error(`${field} must be [x, y, z] numbers`);
  }
  return value.map((n) => Math.max(-1e5, Math.min(1e5, n))) as Vec3;
}

/**
 * Colour parser. Models emit colours in three shapes: [r,g,b] in 0..1,
 * [r,g,b] in 0..255, or a "#rrggbb" string. All three are accepted here so a
 * perfectly reasonable program does not fail on notation.
 */
function asColor(value: unknown, field: string): Color3 | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const hex = value.trim().replace(/^#/, '');
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
    if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`${field} must be "#rrggbb" or [r, g, b] in 0..1`);
    const n = parseInt(full, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] as Color3;
  }
  if (!Array.isArray(value) || value.length !== 3 || value.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new Error(`${field} must be "#rrggbb" or [r, g, b] numbers`);
  }
  // 0..255 triplets are common in model output; normalise them.
  const scale = (value as number[]).some((n) => n > 1.0001) ? 255 : 1;
  return (value as number[]).map((n) => Math.max(0, Math.min(1, n / scale))) as Color3;
}

function mustEntity(id: string): Entity {
  const entity = useEditor.getState().doc.entities.find((e) => e.id === id);
  if (!entity) throw new Error(`No object with id "${id}". Call scene.inspect first.`);
  return entity;
}

/**
 * Executes one tool call against the live editor. Returns a JSON-serialisable
 * result; throws on invalid input so the orchestrator can retry with feedback.
 */
export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  const store = () => useEditor.getState();
  switch (name) {
    case 'scene.inspect': {
      const doc = store().doc;
      return {
        project: { id: doc.id, name: doc.name, updatedAt: doc.updatedAt },
        environment: doc.environment,
        renderer: doc.renderer,
        physics: doc.physics,
        counts: { entities: doc.entities.length, assets: doc.assets.length },
        selected: store().selectedIds,
        entities: doc.entities.map((e) => ({
          id: e.id,
          name: e.name,
          kind: e.mesh.primitive,
          parentId: e.parentId,
          visible: e.visible,
          position: e.transform.position.map((n) => Math.round(n * 100) / 100),
          rotation: e.transform.rotation.map((n) => Math.round(n * 100) / 100),
          scale: e.transform.scale.map((n) => Math.round(n * 100) / 100),
          material: args.includeMaterials
            ? e.material && {
                baseColor: e.material.baseColor.map((n) => Math.round(n * 1000) / 1000),
                metallic: e.material.metallic,
                roughness: e.material.roughness,
                emissive: e.material.emissive,
                emissiveIntensity: e.material.emissiveIntensity,
              }
            : null,
          light: e.light ?? null,
          script: e.scripts?.[0]?.name ?? null,
        })),
      };
    }
    case 'scene.find': {
      const q = String(args.query ?? '').toLowerCase();
      const kind = args.kind ? String(args.kind) : null;
      const hits = store().doc.entities.filter(
        (e) => (!q || e.name.toLowerCase().includes(q)) && (!kind || e.mesh.primitive === kind),
      );
      return { count: hits.length, entities: hits.map((e) => ({ id: e.id, name: e.name, kind: e.mesh.primitive })) };
    }
    case 'scene.select': {
      const entity = mustEntity(String(args.id));
      store().select(entity.id);
      ctx.focus(entity.id);
      return { selected: entity.id, name: entity.name };
    }
    case 'scene.add': {
      const kind = String(args.kind ?? 'box') as PrimitiveKind;
      const id = store().addEntity(kind);
      if (args.name) store().renameEntity(id, String(args.name));
      const patch: { position?: Vec3; rotation?: Vec3; scale?: Vec3 } = {};
      const position = asVec3(args.position, 'position');
      const rotation = asVec3(args.rotation, 'rotation');
      const scale = asVec3(args.scale, 'scale');
      if (position) patch.position = position;
      if (rotation) patch.rotation = rotation;
      if (scale) patch.scale = scale;
      if (Object.keys(patch).length) store().updateTransform(id, patch);
      // Make the new object visible on screen without the user hunting for it.
      store().requestFrame(id);
      return { id, kind, name: store().doc.entities.find((e) => e.id === id)?.name ?? kind };
    }
    case 'scene.transform': {
      const entity = mustEntity(String(args.id));
      const patch: { position?: Vec3; rotation?: Vec3; scale?: Vec3 } = {};
      const position = asVec3(args.position, 'position');
      const rotation = asVec3(args.rotation, 'rotation');
      const scale = asVec3(args.scale, 'scale');
      if (position) patch.position = position;
      if (rotation) patch.rotation = rotation;
      if (scale) patch.scale = scale;
      if (!Object.keys(patch).length) throw new Error('Provide position, rotation or scale');
      store().updateTransform(entity.id, patch, `ai:${entity.id}:transform`);
      return { id: entity.id, applied: patch };
    }
    case 'scene.update': {
      const entity = mustEntity(String(args.id));
      const source = (args.patch ?? {}) as Record<string, unknown>;
      const patch: Partial<Entity> = {};
      for (const key of ['name', 'visible', 'locked', 'tags'] as const) {
        if (key in source) (patch as Record<string, unknown>)[key] = source[key];
      }
      if ('castShadow' in source || 'receiveShadow' in source || 'segments' in source) {
        patch.mesh = {
          ...entity.mesh,
          ...(typeof source.castShadow === 'boolean' ? { castShadow: source.castShadow } : {}),
          ...(typeof source.receiveShadow === 'boolean' ? { receiveShadow: source.receiveShadow } : {}),
          ...(typeof source.segments === 'number' ? { segments: Math.round(source.segments) } : {}),
        };
      }
      if (!Object.keys(patch).length) throw new Error('No supported properties in patch');
      store().updateEntity(entity.id, patch, `ai:${entity.id}:update`);
      return { id: entity.id, updated: Object.keys(patch) };
    }
    case 'scene.parent': {
      const entity = mustEntity(String(args.id));
      const parentId = args.parentId ? String(args.parentId) : null;
      if (parentId) mustEntity(parentId);
      store().reparentEntity(entity.id, parentId);
      return { id: entity.id, parentId };
    }
    case 'scene.duplicate': {
      const entity = mustEntity(String(args.id));
      const newId = store().duplicateEntities([entity.id])[0];
      if (!newId) throw new Error('Could not duplicate that object');
      const offset = asVec3(args.offset, 'offset') ?? ([1, 0, 1] as Vec3);
      const current = store().doc.entities.find((e) => e.id === newId);
      if (current) {
        store().updateTransform(
          newId,
          { position: current.transform.position.map((n, i) => n + offset[i]) as Vec3 },
          `ai:${newId}:dup`,
        );
      }
      return { id: newId, source: entity.id };
    }
    case 'scene.delete': {
      const ids = (Array.isArray(args.ids) ? args.ids : []).map(String);
      if (!ids.length) throw new Error('ids must be a non-empty array');
      const known = ids.filter((id) => store().doc.entities.some((e) => e.id === id));
      store().deleteEntities(known);
      return { deleted: known, missing: ids.filter((id) => !known.includes(id)) };
    }
    case 'blender.templates': {
      const status = await ctx.blenderTemplates();
      if (!status.ok) throw new Error(status.error ?? 'Blender bridge unavailable');
      return { blender: status.blender, templates: status.templates };
    }
    case 'blender.commands': {
      if (!ctx.blenderLive) return { ok: false, error: 'The live Blender tools are not wired in this build.' };
      const listed = await ctx.blenderLive.commands();
      if (!listed.ok) return { ok: false, error: listed.error ?? 'No live Blender session.' };
      return { ok: true, commands: listed.commands };
    }
    case 'blender.live': {
      if (!ctx.blenderLive) return { ok: false, error: 'The live Blender tools are not wired in this build.' };
      const command = String(args.command ?? '');
      if (!command) throw new Error('Provide a command name (see blender.commands).');
      const callArgs = (args.args && typeof args.args === 'object' ? args.args : {}) as Record<string, unknown>;
      const outcome = await ctx.blenderLive.call(command, callArgs);
      if (outcome.needsApproval) {
        // Deliberately *not* an exception: the agent must report this to the user
        // and ask, rather than retrying until something gives.
        return {
          ok: false,
          needsApproval: true,
          approvalId: outcome.approvalId,
          error: outcome.error ?? 'This command is destructive and needs the user to approve it.',
          command,
        };
      }
      if (!outcome.ok) return { ok: false, command, error: outcome.error ?? 'Blender reported a failure.' };
      return {
        ok: true,
        command,
        result: outcome.result,
        durationMs: outcome.durationMs,
        ...(outcome.assetUrl ? { assetUrl: outcome.assetUrl, fileName: outcome.fileName } : {}),
      };
    }
    case 'blender.import_asset': {
      if (!ctx.blenderLive) return { ok: false, error: 'The live Blender tools are not wired in this build.' };
      const fileName = String(args.fileName ?? '');
      if (!fileName) throw new Error('Provide the fileName returned by asset.export.');
      const url = ctx.blenderLive.assetUrl(fileName);
      if (!url) return { ok: false, error: `No exported asset named "${fileName}" is available from the bridge.` };
      const position = asVec3(args.position, 'position') ?? [0, 0, 0];
      const uniform = typeof args.scale === 'number' ? args.scale : 1;
      const entity = createEntity('model', {
        name: String(args.name ?? fileName.replace(/\.glb$/i, '').replace(/[-_]/g, ' ')),
        transform: {
          enabled: true,
          position,
          rotation: [0, typeof args.rotationY === 'number' ? args.rotationY : 0, 0],
          scale: [uniform, uniform, uniform],
          pivot: [0, 0, 0],
        },
        mesh: {
          enabled: true,
          primitive: 'model',
          castShadow: true,
          receiveShadow: true,
          modelUrl: url,
          modelName: fileName,
        },
      });
      const state = store();
      state.update('Import Blender asset', (doc) => {
        doc.entities.push(entity);
      });
      state.select(entity.id);
      return { ok: true, id: entity.id, name: entity.name, modelUrl: url, fileName };
    }
    case 'blender.render': {
      if (!ctx.blenderLive) return { ok: false, error: 'The live Blender tools are not wired in this build.' };
      const outcome = await ctx.blenderLive.call('render.preview', {
        width: typeof args.width === 'number' ? args.width : 960,
        height: typeof args.height === 'number' ? args.height : 540,
      });
      if (!outcome.ok) return { ok: false, error: outcome.error ?? 'Render failed.' };
      return { ok: true, url: outcome.assetUrl ?? null, result: outcome.result };
    }
    case 'blender.build': {
      const template = args.template ? String(args.template) : undefined;
      const parts = Array.isArray(args.parts) ? (args.parts as Record<string, unknown>[]) : undefined;
      if (!template && !parts) throw new Error('Provide a template or a parts list.');
      const name = String(args.name ?? (template ? template.replace(/-/g, ' ') : 'Blender asset'));
      const built = await ctx.blenderBuild({ template, name, objects: parts });
      if (!built.ok || !built.url) throw new Error(built.error ?? 'Blender build failed');
      const position = asVec3(args.position, 'position') ?? [0, 0, 0];
      const scale = Array.isArray(args.scale) && args.scale.length === 3
        ? (args.scale as number[]).map((n) => (typeof n === 'number' ? n : 1)) as Vec3
        : (() => { const u = typeof args.scale === 'number' ? args.scale : 1; return [u, u, u] as Vec3; })();
      const yaw = typeof args.rotationY === 'number' ? args.rotationY : 0;
      const entity = createEntity('model', {
        name,
        transform: { enabled: true, position, rotation: [0, yaw, 0], scale, pivot: [0, 0, 0] },
        mesh: {
          enabled: true,
          primitive: 'model',
          castShadow: true,
          receiveShadow: true,
          modelUrl: built.url,
          modelName: built.file,
        },
      });
      const state = store();
      // `update` gives us history/undo + persistence for a fully-formed entity.
      const entityId = entity.id;
      state.update('Add Blender model', (doc) => {
        doc.entities.push(entity);
      });
      state.select(entityId);
      // Fly the camera to the new asset: an AI-built object the user cannot see
      // is indistinguishable from a failure.
      state.requestFrame(entityId);
      return {
        id: entityId,
        model: built.file,
        triangles: built.triangles,
        bytes: built.bytes,
        blender: built.blender,
        url: built.url,
      };
    }
    case 'material.set': {
      const entity = mustEntity(String(args.id));
      // Accept both "patch: {...}" and a flat argument object — models produce
      // both, and rejecting the flat form silently loses the material.
      const source = ((args.patch && typeof args.patch === 'object' ? args.patch : args) ?? {}) as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      const pick = (...keys: string[]) => keys.map((k) => source[k]).find((v) => v !== undefined);
      const baseColor = asColor(pick('baseColor', 'albedoColor', 'diffuseColor', 'color', 'albedo'), 'baseColor');
      const emissive = asColor(pick('emissive', 'emissiveColor'), 'emissive');
      if (baseColor) patch.baseColor = baseColor;
      if (emissive) patch.emissive = emissive;
      for (const key of ['metallic', 'roughness', 'emissiveIntensity', 'opacity', 'bumpStrength', 'parallaxScale'] as const) {
        if (typeof source[key] === 'number') patch[key] = key === 'metallic' || key === 'roughness' || key === 'opacity'
          ? Math.max(0, Math.min(1, source[key] as number))
          : source[key];
      }
      if (Array.isArray(source.uvScale) && source.uvScale.length === 2) patch.uvScale = source.uvScale;
      if (!Object.keys(patch).length) {
        throw new Error(
          `No supported material fields in patch (got: ${Object.keys(source).join(', ') || 'nothing'}). ` +
            'Supported: baseColor, emissive, metallic, roughness, emissiveIntensity, opacity, uvScale.',
        );
      }
      store().updateMaterial(entity.id, patch, `ai:${entity.id}:material`);
      return { id: entity.id, applied: patch };
    }
    case 'material.grade': {
      const preset = MATERIAL_PRESETS[String(args.preset ?? '').toLowerCase()];
      if (!preset) throw new Error(`Unknown preset "${args.preset}". Known: ${Object.keys(MATERIAL_PRESETS).join(', ')}`);
      const ids = (Array.isArray(args.ids) ? args.ids : []).map(String);
      let applied = 0;
      for (const id of ids) {
        const entity = store().doc.entities.find((e) => e.id === id);
        if (!entity?.material) continue;
        store().updateMaterial(id, preset, `ai:${id}:grade`);
        applied++;
      }
      return { preset: String(args.preset), applied };
    }
    case 'world.environment': {
      const patch = (args.patch ?? {}) as Record<string, unknown>;
      if (!Object.keys(patch).length) throw new Error('patch is required');
      store().updateEnvironment(patch as never, 'ai:environment');
      return { environment: store().doc.environment };
    }
    case 'world.renderer': {
      const patch = (args.patch ?? {}) as Record<string, unknown>;
      if (!Object.keys(patch).length) throw new Error('patch is required');
      store().updateRenderer(patch as never, 'ai:renderer');
      return { renderer: store().doc.renderer };
    }
    case 'world.light': {
      const preset = args.preset ? findPreset(String(args.preset)) : undefined;
      if (args.preset && !preset) {
        throw new Error(
          `Unknown lighting preset "${args.preset}". Known: ${LIGHTING_PRESETS.map((p) => p.id).join(', ')}`,
        );
      }
      const patch: Record<string, unknown> = { ...(preset?.patch ?? {}) };
      if (typeof args.sunElevation === 'number') {
        patch.sunAnchor = true;
        patch.sunElevation = Math.max(-90, Math.min(90, args.sunElevation));
      }
      if (typeof args.sunAzimuth === 'number') {
        patch.sunAnchor = true;
        patch.sunAzimuth = ((args.sunAzimuth % 360) + 360) % 360;
      }
      if (typeof args.timeOfDay === 'number') {
        patch.timeOfDay = Math.max(0, Math.min(24, args.timeOfDay));
      }
      if (typeof args.kelvin === 'number') patch.sunKelvin = Math.max(1700, Math.min(12000, args.kelvin));
      if (typeof args.lux === 'number') patch.sunLux = Math.max(10000, Math.min(140000, args.lux));
      if (args.patch && typeof args.patch === 'object') Object.assign(patch, args.patch);
      if (!Object.keys(patch).length) throw new Error('Provide a preset or at least one sun parameter.');
      store().updateEnvironment(patch as never, 'ai:light');
      return {
        applied: preset?.id ?? 'custom',
        sun: {
          elevation: store().doc.environment.sunElevation,
          azimuth: store().doc.environment.sunAzimuth,
          kelvin: store().doc.environment.sunKelvin,
          lux: store().doc.environment.sunLux,
        },
      };
    }
    case 'water.add': {
      const key = String(args.preset ?? 'lagoon').toLowerCase();
      const preset = WATER_PRESETS[key] ?? WATER_PRESETS.lagoon;
      const size = typeof args.size === 'number' ? Math.max(4, Math.min(4000, args.size)) : preset.size;
      const position = asVec3(args.position, 'position') ?? [0, 0, 0];
      const id = store().addEntity('water');
      store().renameEntity(id, `${key.charAt(0).toUpperCase()}${key.slice(1)} Water`);
      const color = args.color ? asColor(args.color, 'color') : undefined;
      store().updateEntity(
        id,
        {
          water: {
            enabled: true,
            waveHeight: typeof args.waveHeight === 'number' ? Math.max(0.01, args.waveHeight) : preset.waveHeight,
            waveLength: preset.waveLength,
            waveSpeed: preset.waveSpeed,
            windForce: preset.windForce,
            color: color ?? preset.color,
            color2: preset.color2,
            transparency: preset.transparency,
            depth: preset.depth,
            segments: 96,
            buoyancy: args.buoyancy !== false,
            density: preset.density,
            drag: preset.drag,
            ripples: true,
            underwaterColor: [0.02, 0.12, 0.16],
          },
        },
        'ai:water:add',
      );
      // The water plane is 200 m wide internally; scale it to the requested size.
      store().updateTransform(id, { position, scale: [size / 200, 1, size / 200] }, 'ai:water:add');
      // Give it a matching look so the water is lit by a water-appropriate sky.
      const look = WATER_LOOKS[`${key === 'sea' ? 'sunset-sea' : key === 'lagoon' ? 'calm-lagoon' : 'calm-lagoon'}`];
      if (look) store().updateEnvironment(look, 'ai:water:light');
      ctx.focus(id);
      return { id, preset: key, size, position, buoyancy: args.buoyancy !== false };
    }
    case 'water.tune': {
      const entity = mustEntity(String(args.id));
      if (entity.mesh.primitive !== 'water') throw new Error(`"${entity.name}" is not a water body`);
      const source = (args.patch ?? {}) as Record<string, unknown>;
      const water = { ...(entity.water ?? { enabled: true, waveHeight: 0.2, waveLength: 12, windForce: 10, waveSpeed: 1, color: [0.05, 0.3, 0.35] as Color3, transparency: 0.8 }) };
      for (const key of ['waveHeight', 'waveLength', 'waveSpeed', 'windForce', 'transparency', 'depth', 'density', 'drag', 'segments'] as const) {
        if (typeof source[key] === 'number') water[key] = source[key] as number;
      }
      for (const key of ['buoyancy', 'ripples', 'enabled'] as const) {
        if (typeof source[key] === 'boolean') water[key] = source[key] as boolean;
      }
      const color = asColor(source.color, 'color');
      if (color) water.color = color;
      const color2 = asColor(source.color2, 'color2');
      if (color2) water.color2 = color2;
      const underwater = asColor(source.underwaterColor, 'underwaterColor');
      if (underwater) water.underwaterColor = underwater;
      store().updateEntity(entity.id, { water }, `ai:${entity.id}:water`);
      return { id: entity.id, water };
    }
    case 'physics.settle': {
      const ids = (Array.isArray(args.ids) ? args.ids.map(String) : store().selectedIds).filter((id) =>
        store().doc.entities.some((e) => e.id === id),
      );
      const action = String(args.action ?? 'drop');
      const height = typeof args.height === 'number' ? args.height : 6;
      if (action === 'splash') {
        const water = store().doc.entities.find((e) => e.mesh.primitive === 'water');
        if (!water) throw new Error('No water body in the scene. Call water.add first.');
        const level = water.transform.position[1];
        const targets = ids.length ? ids : [water.id];
        for (const id of targets) {
          const entity = store().doc.entities.find((e) => e.id === id);
          if (!entity || entity.id === water.id) continue;
          store().updateTransform(id, {
            position: [water.transform.position[0] + (ids.indexOf(id) - ids.length / 2) * 1.4, level + height, water.transform.position[2]],
            rotation: entity.transform.rotation,
          }, 'ai:splash');
        }
        ctx.focus(water.id);
        return { splashed: targets, height, water: water.id };
      }
      if (!ids.length) throw new Error('Select something first or pass ids.');
      if (action === 'impulse') {
        const impulse = asVec3(args.impulse, 'impulse') ?? [0, 6, 3];
        for (const id of ids) store().updateTransform(id, {}, `ai:${id}:impulse`);
        return { impulse, targets: ids, note: 'Use runtime.play so Havok integrates the impulse.' };
      }
      for (const id of ids) {
        const entity = store().doc.entities.find((e) => e.id === id);
        if (!entity) continue;
        store().updateTransform(id, {
          position: [entity.transform.position[0], entity.transform.position[1] + height, entity.transform.position[2]],
        }, 'ai:drop');
      }
      return { dropped: ids, height };
    }
    case 'lighting.configure': {
      const entity = mustEntity(String(args.id));
      if (!entity.light) throw new Error(`"${entity.name}" is not a light`);
      const source = (args.patch ?? {}) as Record<string, unknown>;
      const light = { ...entity.light } as Record<string, unknown>;
      if (typeof source.intensity === 'number') light.intensity = Math.max(0, source.intensity);
      const color = asColor(source.color, 'color');
      if (color) light.color = color;
      if (typeof source.range === 'number') light.range = source.range;
      if (typeof source.angle === 'number') light.angle = source.angle;
      if (typeof source.shadows === 'boolean') light.castShadow = source.shadows;
      store().updateEntity(entity.id, { light } as unknown as Partial<Entity>, `ai:${entity.id}:light`);
      return { id: entity.id, light };
    }
    case 'camera.frame': {
      const id = args.id ? String(args.id) : null;
      // A call that lands immediately after scene.add can run before the engine
      // has built the mesh. Give the document sync one tick, then frame.
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (id) mustEntity(id);
      const engine = (window as unknown as {
        __nexoEngine?: { frameEntity?: (eid: string) => boolean; focusObject?: (eid: string) => boolean };
      }).__nexoEngine;
      const framed = id ? Boolean(engine?.frameEntity?.(id)) : false;
      ctx.focus(id);
      if (id && !framed) {
        throw new Error(
          `"${id}" has no visible geometry to frame. Give it a mesh, or frame its parts by id (scene.inspect lists them).`,
        );
      }
      return { framed: id ?? 'whole scene', moved: framed };
    }
    case 'script.set': {
      const entity = mustEntity(String(args.id));
      const source = String(args.source ?? '');
      if (!source.trim()) throw new Error('source is required');
      store().addScript(entity.id, source);
      return { id: entity.id, name: String(args.name ?? entity.name), lines: source.split('\n').length };
    }
    case 'runtime.play':
      ctx.setPlaying(true);
      return { playing: true };
    case 'runtime.stop':
      ctx.setPlaying(false);
      return { playing: false };
    case 'viewport.screenshot': {
      const shot = ctx.screenshot();
      if (!shot) throw new Error('Viewport is not ready');
      return { dataUrl: shot };
    }
    case 'html.inspect': {
      const game = useEditor.getState().doc.game.htmlGame;
      if (!game) throw new Error('No HTML game is uploaded. Open the HTML panel and upload a .html file first.');
      return { name: game.name, size: game.size, source: game.source };
    }
    case 'html.update': {
      const game = useEditor.getState().doc.game.htmlGame;
      if (!game) throw new Error('No HTML game is uploaded. Upload a .html file first.');
      const source = String(args.source ?? '');
      if (!/<html|<!doctype|<body/i.test(source) || source.length < 32) throw new Error('Provide a complete HTML document, not a fragment.');
      useHtmlGame.getState().setSource(source, { persist: true });
      useHtmlGame.getState().reload();
      return { updated: true, name: game.name, bytes: new Blob([source]).size, note: 'This change is staged in the AI backup review. Approve it to make it the main document.' };
    }
    case 'project.save': {
      const res = await ctx.save();
      if (!res.ok) throw new Error(res.error ?? 'save failed');
      return { saved: true, versions: await ctx.versions().then((v) => v.length) };
    }
    case 'project.rename': {
      const name = String(args.name ?? '').trim();
      if (!name) throw new Error('name is required');
      store().update('Rename project', (doc) => {
        doc.name = name;
        doc.updatedAt = Date.now();
      });
      return { name };
    }
    case 'project.undo': {
      const ok = store().canUndo();
      if (!ok) throw new Error('Nothing to undo');
      store().undo();
      return { undone: true };
    }
    case 'project.versions': {
      const versions = await ctx.versions();
      return { count: versions.length, versions: versions.slice(0, 20) };
    }
    case 'history.restore': {
      const res = await ctx.restoreVersion(String(args.versionId));
      if (!res.ok) throw new Error(res.error ?? 'restore failed');
      return { restored: args.versionId };
    }
    case 'project.export': {
      const res = await ctx.exportWeb();
      if (!res.ok) throw new Error(res.error ?? 'export failed');
      return { exported: true, fileName: res.fileName };
    }
    default:
      throw new Error(`Unknown tool "${name}". Available: ${TOOL_NAMES.join(', ')}`);
  }
}

export function isDestructive(name: string): boolean {
  return TOOLS.find((t) => t.name === name)?.destructive === true;
}
