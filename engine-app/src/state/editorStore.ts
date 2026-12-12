import { create } from 'zustand';
import { clone, uid } from '../engine/ids';
import { RIG_LIGHT_TAG } from '../engine/SceneSync';
import { createEntity, createProjectDocument, createStarterScene, makeMaterial } from '../engine/factories';
import { HistoryStack } from './history';
import type {
  AnimationClip,
  AssetRecord,
  BuildJob,
  ConsoleEntry,
  ConsoleLevel,
  EditorTool,
  Entity,
  EnvironmentSettings,
  GameSettings,
  MaterialComponent,
  PerformanceSample,
  PhysicsSettings,
  PrimitiveKind,
  ProjectDocument,
  RendererSettings,
  ScriptComponent,
  ShaderGraph,
  Vec3,
} from '../engine/types';

export type BottomTab = 'assets' | 'library' | 'timeline' | 'animation' | 'console' | 'debug' | 'profiler' | 'builds';
export type LeftTab = 'hierarchy' | 'assets' | 'components';
export type RightTab = 'inspector' | 'material' | 'environment' | 'physics' | 'lab' | 'scripts';
export type CenterMode = 'scene' | 'shader' | 'ui' | 'script' | 'settings' | 'photo' | 'html' | 'blender';

export interface LayoutSizes {
  left: number;
  right: number;
  bottom: number;
}

interface EditorState {
  doc: ProjectDocument;
  selectedIds: string[];
  primaryId: string | null;
  tool: EditorTool;
  toolSpace: 'world' | 'local';
  snapping: boolean;
  gridVisible: boolean;
  leftTab: LeftTab;
  rightTab: RightTab;
  bottomTab: BottomTab;
  centerMode: CenterMode;
  layout: LayoutSizes;
  collapsed: { left: boolean; right: boolean; bottom: boolean };
  history: HistoryStack;
  historyVersion: number;
  console: ConsoleEntry[];
  perf: PerformanceSample | null;
  perfHistory: PerformanceSample[];
  isPlaying: boolean;
  isPaused: boolean;
  playMode: 'firstPerson' | 'thirdPerson' | 'orbit';
  autosaveAt: number | null;
  dirty: boolean;
  saveStatus: 'saved' | 'unsaved' | 'saving' | 'error';
  buildJobs: BuildJob[];
  activeShaderGraph: string | null;
  activeScriptId: string | null;
  activeAnimation: string | null;
  timelinePlayhead: number;
  timelinePlaying: boolean;
  assetSelection: string | null;
  toast: { id: string; message: string; kind: 'info' | 'success' | 'error' } | null;
  engineBackend: 'webgpu' | 'webgl2' | null;
  featureStatus: { key: string; label: string; active: boolean; note: string; experimental?: boolean }[];
  qualityNote: string | null;
  /** Bumped whenever the engine camera should frame an object (auto-frame). */
  focusRequest: { id: string; at: number } | null;

  // --- document mutations
  setDoc: (doc: ProjectDocument, options?: { historyLabel?: string; mergeKey?: string }) => void;
  resetDocument: (doc: ProjectDocument) => void;
  update: (label: string, mutator: (doc: ProjectDocument) => void, mergeKey?: string) => void;
  addEntity: (kind: PrimitiveKind, parentId?: string | null) => string;
  /**
   * Adds an imported model as a first-class entity at **exactly** `position`.
   *
   * This is the drop path. `addEntity` deliberately spirals new objects out to
   * the first free spot on the stage, which is right for the palette and wrong
   * for a drag-and-drop: the user already chose where the thing goes with the
   * mouse. No framing, no centring, no "move it out of the way" — the entity
   * lands on the point handed in, is selected, and shows up in the outliner.
   */
  insertModelAt: (input: {
    modelUrl: string;
    modelName: string;
    name?: string;
    position: [number, number, number];
    rotationY?: number;
    scale?: number;
    assetId?: string;
  }) => string;
  deleteEntities: (ids: string[]) => void;
  duplicateEntities: (ids: string[]) => string[];
  renameEntity: (id: string, name: string) => void;
  reparentEntity: (id: string, parentId: string | null) => void;
  updateTransform: (id: string, patch: Partial<{ position: Vec3; rotation: Vec3; scale: Vec3 }>, mergeKey?: string) => void;
  updateEntity: (id: string, patch: Partial<Entity>, mergeKey?: string) => void;
  updateMaterial: (entityId: string, patch: Partial<MaterialComponent>, mergeKey?: string) => void;
  updateEnvironment: (patch: Partial<EnvironmentSettings>, mergeKey?: string) => void;
  updatePhysicsSettings: (patch: Partial<PhysicsSettings>, mergeKey?: string) => void;
  updateRenderer: (patch: Partial<RendererSettings>, mergeKey?: string) => void;
  updateGame: (patch: Partial<GameSettings>, mergeKey?: string) => void;
  addScript: (entityId: string, template?: string) => string;
  updateScript: (entityId: string, scriptId: string, patch: Partial<ScriptComponent>, mergeKey?: string) => void;
  removeScript: (entityId: string, scriptId: string) => void;
  addMaterial: (assetId?: string) => string;
  assignMaterialAsset: (entityId: string, assetId: string) => void;
  addAsset: (asset: AssetRecord) => void;
  removeAsset: (id: string) => void;
  addShaderGraph: () => string;
  updateShaderGraph: (id: string, graph: ShaderGraph, mergeKey?: string) => void;
  addAnimationClip: () => string;
  updateAnimation: (clipId: string, mutator: (clip: AnimationClip) => void, mergeKey?: string) => void;
  setBuildJobs: (jobs: BuildJob[]) => void;
  updateBuildJob: (job: BuildJob) => void;

  // --- selection + UI
  select: (id: string | null, additive?: boolean) => void;
  setSelectedIds: (ids: string[]) => void;
  setTool: (tool: EditorTool) => void;
  setToolSpace: (space: 'world' | 'local') => void;
  toggleSnapping: () => void;
  toggleGrid: () => void;
  setLayout: (patch: Partial<LayoutSizes>) => void;
  toggleCollapse: (panel: 'left' | 'right' | 'bottom') => void;
  setLeftTab: (tab: LeftTab) => void;
  setRightTab: (tab: RightTab) => void;
  setBottomTab: (tab: BottomTab) => void;
  setCenterMode: (mode: CenterMode) => void;
  setActiveShaderGraph: (id: string | null) => void;
  setActiveScript: (id: string | null) => void;
  setActiveAnimation: (id: string | null) => void;
  setTimelinePlayhead: (t: number) => void;
  setTimelinePlaying: (playing: boolean) => void;
  setAssetSelection: (id: string | null) => void;

  // --- runtime + io
  log: (level: ConsoleLevel, source: string, message: string) => void;
  clearConsole: () => void;
  setPerf: (sample: PerformanceSample) => void;
  setPlaying: (playing: boolean) => void;
  setPaused: (paused: boolean) => void;
  setPlayMode: (mode: 'firstPerson' | 'thirdPerson' | 'orbit') => void;
  setSaveStatus: (status: EditorState['saveStatus']) => void;
  setAutosaveAt: (at: number | null) => void;
  markDirty: () => void;
  setToast: (message: string, kind?: 'info' | 'success' | 'error') => void;
  /** Asks the engine to fly the camera to an object (no-op without an engine). */
  requestFrame: (id: string) => void;
  clearToast: () => void;
  setEngineBackend: (backend: 'webgpu' | 'webgl2') => void;
  setFeatureStatus: (status: EditorState['featureStatus']) => void;
  setQualityNote: (note: string | null) => void;

  // --- history
  undo: () => ProjectDocument | null;
  redo: () => ProjectDocument | null;
  canUndo: () => boolean;
  canRedo: () => boolean;

  // --- selectors
  entity: (id: string | null) => Entity | null;
  primary: () => Entity | null;
  children: (id: string | null) => Entity[];
}

const DEFAULT_SCRIPT = `// Nexo script — runs inside the play-mode sandbox.
// api.* is the entity API, ctx.* is the frame context.
api.log('script started on', ctx.entity.name);

// Example: bob the object while the game runs.
// api.setPosition(
//   api.getTransform().position[0],
//   0.5 + Math.sin(ctx.time * 2) * 0.25,
//   api.getTransform().position[2],
// );
`;

function initialDoc(): ProjectDocument {
  const doc = createProjectDocument('Nexo Studio Demo');
  return doc;
}

export const useEditor = create<EditorState>((set, get) => ({
  doc: initialDoc(),
  selectedIds: [],
  primaryId: null,
  tool: 'move',
  toolSpace: 'world',
  snapping: false,
  gridVisible: true,
  leftTab: 'hierarchy',
  rightTab: 'inspector',
  bottomTab: 'console',
  centerMode: 'scene',
  layout: { left: 280, right: 320, bottom: 240 },
  collapsed: { left: false, right: false, bottom: false },
  history: new HistoryStack(),
  historyVersion: 0,
  console: [],
  perf: null,
  perfHistory: [],
  isPlaying: false,
  isPaused: false,
  playMode: 'thirdPerson',
  autosaveAt: null,
  dirty: false,
  saveStatus: 'saved',
  buildJobs: [],
  activeShaderGraph: null,
  activeScriptId: null,
  activeAnimation: null,
  timelinePlayhead: 0,
  timelinePlaying: false,
  assetSelection: null,
  toast: null,
  focusRequest: null,
  engineBackend: null,
  featureStatus: [],
  qualityNote: null,

  setDoc: (doc, options) => {
    const state = get();
    if (options?.historyLabel) {
      state.history.push(options.historyLabel, state.doc, options.mergeKey);
    }
    set({
      doc: { ...doc, updatedAt: Date.now() },
      dirty: true,
      saveStatus: 'unsaved',
      historyVersion: state.historyVersion + 1,
      selectedIds: state.selectedIds.filter((id) => doc.entities.some((e) => e.id === id)),
      primaryId: doc.entities.some((e) => e.id === state.primaryId) ? state.primaryId : null,
    });
  },

  resetDocument: (doc) => {
    useEditor.getState().history.clear();
    set({
      doc: { ...doc },
      selectedIds: [],
      primaryId: null,
      dirty: false,
      saveStatus: 'saved',
      historyVersion: 0,
    });
  },

  update: (label, mutator, mergeKey) => {
    const state = get();
    const next = clone(state.doc);
    mutator(next);
    next.updatedAt = Date.now();
    state.history.push(label, state.doc, mergeKey);
    set({
      doc: next,
      dirty: true,
      saveStatus: 'unsaved',
      historyVersion: state.historyVersion + 1,
    });
  },

  addEntity: (kind, parentId = null) => {
    const entity = createEntity(kind, { parentId });
    const state = get();
    // New objects land on the visible "stage" and get the first *free* spot in a
    // spiral around it. The old per-kind ring put every first-of-its-kind object
    // at the same coordinate, so a tree, a house and a rock landed inside each
    // other — visible, but unusable.
    const stageKinds = new Set(['ground', 'water', 'terrain']);
    const occupied = state.doc.entities
      .filter((e) => e.mesh.enabled && !stageKinds.has(e.mesh.primitive) && !e.tags?.includes(RIG_LIGHT_TAG))
      .map((e) => e.transform.position);
    const base: [number, number, number] = [entity.transform.position[0], entity.transform.position[1], entity.transform.position[2]];
    // Only neighbours at a similar height compete for the same spot (a lamp at
    // y=3 does not block a rock at y=0).
    const isFree = (p: [number, number, number]) =>
      occupied.filter((o) => Math.abs(o[1] - p[1]) < 6).every((o) => Math.hypot(o[0] - p[0], o[2] - p[2]) > 1.6);
    if (!isFree(base)) {
      let found = false;
      for (let ring = 1; !found && ring <= 6; ring++) {
        const steps = ring * 6;
        for (let i = 0; i < steps; i++) {
          const angle = (i / steps) * Math.PI * 2 + ring * 0.4;
          const radius = ring * 2.2;
          const candidate: [number, number, number] = [base[0] + Math.cos(angle) * radius, base[1], base[2] + Math.sin(angle) * radius];
          if (isFree(candidate)) {
            entity.transform.position = candidate;
            found = true;
            break;
          }
        }
      }
    }
    state.update(`Add ${entity.name}`, (doc) => {
      doc.entities.push(entity);
    });
    set({
      selectedIds: [entity.id],
      primaryId: entity.id,
      rightTab: 'inspector',
      focusRequest: { id: entity.id, at: Date.now() },
      toast: { id: uid('toast'), message: `${entity.name} added — framed in the viewport`, kind: 'success' },
    });
    window.setTimeout(() => {
      if (get().toast?.message.includes(entity.name)) set({ toast: null });
    }, 2200);
    return entity.id;
  },

  insertModelAt: ({ modelUrl, modelName, name, position, rotationY = 0, scale = 1, assetId }) => {
    const entity = createEntity('model', {
      name: name ?? modelName,
      transform: { enabled: true, position, rotation: [0, rotationY, 0], scale: [scale, scale, scale], pivot: [0, 0, 0] },
      mesh: {
        enabled: true,
        primitive: 'model',
        castShadow: true,
        receiveShadow: true,
        modelUrl,
        modelName,
      },
      tags: assetId ? [`asset:${assetId}`] : [],
    });
    // `update` gives undo/redo + autosave, exactly like every other edit.
    get().update(`Add ${entity.name}`, (doc) => {
      doc.entities.push(entity);
    });
    // Selection is what puts the new object in the left outliner *and* on the
    // right-hand inspector, so the drop is visible in three places at once.
    set({
      selectedIds: [entity.id],
      primaryId: entity.id,
      leftTab: 'hierarchy',
      rightTab: 'inspector',
    });
    return entity.id;
  },

  deleteEntities: (ids) => {
    if (!ids.length) return;
    const state = get();
    // Also remove descendants.
    const toRemove = new Set(ids);
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of state.doc.entities) {
        if (e.parentId && toRemove.has(e.parentId) && !toRemove.has(e.id)) {
          toRemove.add(e.id);
          changed = true;
        }
      }
    }
    state.update(`Delete ${ids.length} object${ids.length > 1 ? 's' : ''}`, (doc) => {
      doc.entities = doc.entities.filter((e) => !toRemove.has(e.id));
    });
    set({
      selectedIds: state.selectedIds.filter((id) => !toRemove.has(id)),
      primaryId: toRemove.has(state.primaryId ?? '') ? null : state.primaryId,
    });
  },

  duplicateEntities: (ids) => {
    const state = get();
    const created: string[] = [];
    state.update(`Duplicate ${ids.length} object${ids.length > 1 ? 's' : ''}`, (doc) => {
      for (const id of ids) {
        const source = doc.entities.find((e) => e.id === id);
        if (!source) continue;
        const copy: Entity = clone(source);
        copy.id = uid('ent');
        copy.name = `${source.name} Copy`;
        copy.transform.position = [
          source.transform.position[0] + 1.2,
          source.transform.position[1],
          source.transform.position[2] + 1.2,
        ];
        copy.material = source.material ? { ...clone(source.material), id: uid('mat') } : undefined;
        copy.scripts = source.scripts.map((s) => ({ ...clone(s), id: uid('scr') }));
        doc.entities.push(copy);
        created.push(copy.id);
      }
    });
    if (created.length) set({ selectedIds: created, primaryId: created[created.length - 1] });
    return created;
  },

  renameEntity: (id, name) => {
    get().update('Rename object', (doc) => {
      const e = doc.entities.find((x) => x.id === id);
      if (e) e.name = name;
    }, `rename:${id}`);
  },

  reparentEntity: (id, parentId) => {
    if (id === parentId) return;
    // Prevent cycles: walk up the prospective parent chain.
    const entities = get().doc.entities;
    let cursor = parentId;
    while (cursor) {
      if (cursor === id) return;
      cursor = entities.find((e) => e.id === cursor)?.parentId ?? null;
    }
    get().update('Reparent object', (doc) => {
      const e = doc.entities.find((x) => x.id === id);
      if (e) e.parentId = parentId;
    });
  },

  updateTransform: (id, patch, mergeKey) => {
    get().update('Transform object', (doc) => {
      const e = doc.entities.find((x) => x.id === id);
      if (!e) return;
      if (patch.position) e.transform.position = patch.position;
      if (patch.rotation) e.transform.rotation = patch.rotation;
      if (patch.scale) e.transform.scale = patch.scale;
    }, mergeKey ?? `transform:${id}`);
  },

  updateEntity: (id, patch, mergeKey) => {
    get().update('Edit object', (doc) => {
      const idx = doc.entities.findIndex((x) => x.id === id);
      if (idx < 0) return;
      const current = doc.entities[idx];
      // Component patches are merged, not replaced: `updateEntity(id, {transform:
      // {position}})` used to drop `transform.enabled`/`rotation`, which made the
      // renderer throw on the next sync (a silent black viewport).
      const next: Entity = { ...current, ...patch };
      if (patch.transform) next.transform = { ...current.transform, ...patch.transform };
      if (patch.mesh) next.mesh = { ...current.mesh, ...patch.mesh };
      if (patch.material) next.material = current.material ? { ...current.material, ...patch.material } : patch.material;
      if (patch.light) next.light = current.light ? { ...current.light, ...patch.light } : patch.light;
      if (patch.water) next.water = current.water ? { ...current.water, ...patch.water } : patch.water;
      if (patch.terrain) next.terrain = current.terrain ? { ...current.terrain, ...patch.terrain } : patch.terrain;
      if (patch.physics) next.physics = current.physics ? { ...current.physics, ...patch.physics } : patch.physics;
      doc.entities[idx] = next;
    }, mergeKey ?? `entity:${id}:${Object.keys(patch).join(',')}`);
  },

  updateMaterial: (entityId, patch, mergeKey) => {
    get().update('Edit material', (doc) => {
      const e = doc.entities.find((x) => x.id === entityId);
      if (!e?.material) return;
      e.material = { ...e.material, ...patch };
      const shared = doc.materials.find((m) => m.id === e.material?.id);
      if (shared) Object.assign(shared, patch);
    }, mergeKey ?? `material:${entityId}:${Object.keys(patch).join(',')}`);
  },

  updateEnvironment: (patch, mergeKey) => {
    get().update('Edit environment', (doc) => {
      doc.environment = { ...doc.environment, ...patch };
    }, mergeKey ?? `env:${Object.keys(patch).join(',')}`);
  },

  updatePhysicsSettings: (patch, mergeKey) => {
    get().update('Edit physics', (doc) => {
      doc.physics = { ...doc.physics, ...patch };
    }, mergeKey ?? `physics:${Object.keys(patch).join(',')}`);
  },

  updateRenderer: (patch, mergeKey) => {
    get().update('Edit renderer', (doc) => {
      doc.renderer = { ...doc.renderer, ...patch };
    }, mergeKey ?? `renderer:${Object.keys(patch).join(',')}`);
  },

  updateGame: (patch, mergeKey) => {
    get().update('Edit game settings', (doc) => {
      doc.game = { ...doc.game, ...patch };
    }, mergeKey ?? `game:${Object.keys(patch).join(',')}`);
  },

  addScript: (entityId, template) => {
    const script: ScriptComponent = {
      enabled: true,
      id: uid('scr'),
      name: 'NewScript',
      language: 'typescript',
      source: template ?? DEFAULT_SCRIPT,
      events: ['start', 'update'],
      parameters: {},
    };
    get().update('Add script', (doc) => {
      doc.entities.find((e) => e.id === entityId)?.scripts.push(script);
    });
    set({ activeScriptId: script.id, centerMode: 'script' });
    return script.id;
  },

  updateScript: (entityId, scriptId, patch, mergeKey) => {
    get().update('Edit script', (doc) => {
      const script = doc.entities.find((e) => e.id === entityId)?.scripts.find((s) => s.id === scriptId);
      if (script) Object.assign(script, patch);
    }, mergeKey ?? `script:${scriptId}:${Object.keys(patch).join(',')}`);
  },

  removeScript: (entityId, scriptId) => {
    get().update('Remove script', (doc) => {
      const e = doc.entities.find((x) => x.id === entityId);
      if (e) e.scripts = e.scripts.filter((s) => s.id !== scriptId);
    });
  },

  addMaterial: (assetId) => {
    const mat: MaterialComponent = makeMaterial('Material ' + (get().doc.materials.length + 1), {
      id: uid('mat'),
      textures: assetId ? { albedo: assetId } : {},
    });
    get().update('Add material', (doc) => {
      doc.materials.push(mat);
      const selected = doc.entities.find((e) => e.id === get().primaryId);
      if (selected) selected.material = clone(mat);
    });
    return mat.id;
  },

  assignMaterialAsset: (entityId, assetId) => {
    get().update('Assign texture', (doc) => {
      const e = doc.entities.find((x) => x.id === entityId);
      if (e?.material) e.material.textures = { ...e.material.textures, albedo: assetId };
    });
  },

  addAsset: (asset) => {
    get().update('Import asset', (doc) => {
      doc.assets = [asset, ...doc.assets];
    });
  },

  removeAsset: (id) => {
    get().update('Remove asset', (doc) => {
      doc.assets = doc.assets.filter((a) => a.id !== id);
    });
  },

  addShaderGraph: () => {
    const graph: ShaderGraph = {
      id: uid('sg'),
      name: `Shader ${get().doc.shaderGraphs.length + 1}`,
      updatedAt: Date.now(),
      nodes: [
        { id: 'n_out', type: 'pbrOutput', label: 'PBR Output', x: 520, y: 180 },
        { id: 'n_base', type: 'color', label: 'Base Color', x: 220, y: 100, value: [0.62, 0.66, 0.74] },
        { id: 'n_metal', type: 'float', label: 'Metallic', x: 220, y: 220, scalar: 0.2 },
        { id: 'n_rough', type: 'float', label: 'Roughness', x: 220, y: 320, scalar: 0.4 },
      ],
      edges: [
        { id: uid('e'), from: 'n_base', fromPort: 'color', to: 'n_out', toPort: 'baseColor' },
        { id: uid('e'), from: 'n_metal', fromPort: 'value', to: 'n_out', toPort: 'metallic' },
        { id: uid('e'), from: 'n_rough', fromPort: 'value', to: 'n_out', toPort: 'roughness' },
      ],
    };
    get().update('Create shader graph', (doc) => {
      doc.shaderGraphs.push(graph);
    });
    set({ activeShaderGraph: graph.id, centerMode: 'shader' });
    return graph.id;
  },

  updateShaderGraph: (id, graph, mergeKey) => {
    get().update('Edit shader graph', (doc) => {
      const idx = doc.shaderGraphs.findIndex((g) => g.id === id);
      if (idx >= 0) doc.shaderGraphs[idx] = { ...graph, updatedAt: Date.now() };
    }, mergeKey ?? `shadergraph:${id}`);
  },

  addAnimationClip: () => {
    const clip: AnimationClip = {
      id: uid('anim'),
      name: `Clip ${get().doc.animations.length + 1}`,
      duration: 3,
      loop: true,
      tracks: [],
    };
    get().update('Add animation clip', (doc) => {
      doc.animations.push(clip);
    });
    set({ activeAnimation: clip.id, bottomTab: 'animation' });
    return clip.id;
  },

  updateAnimation: (clipId, mutator, mergeKey) => {
    get().update('Edit animation', (doc) => {
      const clip = doc.animations.find((c) => c.id === clipId);
      if (clip) mutator(clip);
    }, mergeKey ?? `anim:${clipId}`);
  },

  setBuildJobs: (jobs) => set({ buildJobs: jobs }),
  updateBuildJob: (job) =>
    set((s) => {
      const idx = s.buildJobs.findIndex((j) => j.id === job.id);
      const jobs = idx >= 0 ? s.buildJobs.map((j) => (j.id === job.id ? job : j)) : [job, ...s.buildJobs];
      return { buildJobs: jobs };
    }),

  select: (id, additive) => {
    if (id === null) {
      set({ selectedIds: [], primaryId: null });
      return;
    }
    const state = get();
    if (additive) {
      const has = state.selectedIds.includes(id);
      const next = has ? state.selectedIds.filter((x) => x !== id) : [...state.selectedIds, id];
      set({ selectedIds: next, primaryId: next[next.length - 1] ?? null });
    } else {
      set({ selectedIds: [id], primaryId: id });
    }
  },

  setSelectedIds: (ids) => set({ selectedIds: ids, primaryId: ids[ids.length - 1] ?? null }),
  setTool: (tool) => set({ tool, centerMode: 'scene' }),
  setToolSpace: (space) => set({ toolSpace: space }),
  toggleSnapping: () => set((s) => ({ snapping: !s.snapping })),
  toggleGrid: () => set((s) => ({ gridVisible: !s.gridVisible })),
  setLayout: (patch) => set((s) => ({ layout: { ...s.layout, ...patch } })),
  toggleCollapse: (panel) => set((s) => ({ collapsed: { ...s.collapsed, [panel]: !s.collapsed[panel] } })),
  setLeftTab: (tab) => set({ leftTab: tab, collapsed: { ...get().collapsed, left: false } }),
  setRightTab: (tab) => set({ rightTab: tab, collapsed: { ...get().collapsed, right: false } }),
  setBottomTab: (tab) => set({ bottomTab: tab, collapsed: { ...get().collapsed, bottom: false } }),
  setCenterMode: (mode) => set({ centerMode: mode }),
  setActiveShaderGraph: (id) => set({ activeShaderGraph: id }),
  setActiveScript: (id) => set({ activeScriptId: id }),
  setActiveAnimation: (id) => set({ activeAnimation: id }),
  setTimelinePlayhead: (t) => set({ timelinePlayhead: t }),
  setTimelinePlaying: (playing) => set({ timelinePlaying: playing }),
  setAssetSelection: (id) => set({ assetSelection: id }),

  log: (level, source, message) =>
    set((s) => {
      const entry: ConsoleEntry = { id: uid('log'), at: Date.now(), level, source, message };
      const next = [...s.console, entry];
      if (next.length > 500) next.splice(0, next.length - 500);
      return { console: next };
    }),
  clearConsole: () => set({ console: [] }),
  setPerf: (sample) =>
    set((s) => {
      const history = [...s.perfHistory, sample];
      if (history.length > 120) history.shift();
      return { perf: sample, perfHistory: history };
    }),
  setPlaying: (playing) => set({ isPlaying: playing, isPaused: false }),
  setPaused: (paused) => set({ isPaused: paused }),
  setPlayMode: (mode) => set({ playMode: mode }),
  setSaveStatus: (status) => set({ saveStatus: status, dirty: status !== 'saved' }),
  setAutosaveAt: (at) => set({ autosaveAt: at }),
  markDirty: () => set({ dirty: true, saveStatus: 'unsaved' }),
  requestFrame: (id) => {
    set({ focusRequest: { id, at: Date.now() } });
  },

  setToast: (message, kind = 'info') => {
    const id = uid('toast');
    set({ toast: { id, message, kind } });
    setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 3200);
  },
  clearToast: () => set({ toast: null }),
  setEngineBackend: (backend) => set({ engineBackend: backend }),
  setFeatureStatus: (status) => set({ featureStatus: status }),
  setQualityNote: (note) => set({ qualityNote: note }),

  undo: () => {
    const state = get();
    const result = state.history.undo(state.doc);
    if (!result) {
      state.setToast('Nothing to undo', 'info');
      return null;
    }
    set({
      doc: { ...result.doc },
      dirty: true,
      saveStatus: 'unsaved',
      historyVersion: state.historyVersion + 1,
      selectedIds: state.selectedIds.filter((id) => result.doc.entities.some((e) => e.id === id)),
      primaryId: result.doc.entities.some((e) => e.id === state.primaryId) ? state.primaryId : null,
    });
    state.setToast(`Undo: ${result.label}`, 'info');
    return result.doc;
  },

  redo: () => {
    const state = get();
    const result = state.history.redo(state.doc);
    if (!result) {
      state.setToast('Nothing to redo', 'info');
      return null;
    }
    set({
      doc: { ...result.doc },
      dirty: true,
      saveStatus: 'unsaved',
      historyVersion: state.historyVersion + 1,
    });
    state.setToast(`Redo: ${result.label}`, 'info');
    return result.doc;
  },

  canUndo: () => get().history.canUndo(),
  canRedo: () => get().history.canRedo(),

  entity: (id) => (id ? get().doc.entities.find((e) => e.id === id) ?? null : null),
  primary: () => {
    const s = get();
    return s.primaryId ? s.doc.entities.find((e) => e.id === s.primaryId) ?? null : null;
  },
  children: (id) => get().doc.entities.filter((e) => e.parentId === id),
}));

/** Creates a document for the new-project flow with an optional starter scene. */
export function newProjectDocument(name: string, starter: 'empty' | 'basic'): ProjectDocument {
  if (starter === 'empty') {
    const doc = createProjectDocument(name, {
      entities: [
        createEntity('empty', { id: 'root_world', name: 'World' }),
        createEntity('directionalLight', { id: 'ent_sun', name: 'Sun', parentId: 'root_world' }),
        createEntity('camera', { id: 'ent_maincamera', name: 'Main Camera', parentId: 'root_world' }),
      ],
    });
    return doc;
  }
  const blueprint = createStarterScene();
  return createProjectDocument(name, blueprint);
}
