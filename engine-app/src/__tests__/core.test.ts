import { describe, expect, it, beforeEach } from 'vitest';
import { HistoryStack } from '../state/history';
import { compileGraph } from '../components/ShaderGraphEditor';
import { createEntity, createProjectDocument, createStarterScene, generateTerrainHeights, makeMaterial } from '../engine/factories';
import { capabilitiesSummary, can, capabilitiesFor } from '../security/auth';
import { clamp, eulerToQuat, formatBytes, fbm } from '../engine/math';
import { AgentBridge } from '../agents/bridge';
import { airMass, buoyancyFactor, computeSun, kelvinToColor, waveHeightAt } from '../engine/sunModel';
import { LIGHTING_PRESETS, findPreset } from '../engine/lightingPresets';
import { mechanicalChecks, mergeVerification } from '../ai/verifyScene';
import type { ShaderGraph } from '../engine/types';
import type { BridgeHost } from '../agents/bridge';

describe('history stack', () => {
  it('undoes and redoes document snapshots', () => {
    const stack = new HistoryStack();
    const doc = createProjectDocument('Test');
    const next = { ...doc, name: 'Renamed' };
    stack.push('Rename', doc);
    expect(stack.canUndo()).toBe(true);
    const undone = stack.undo(next);
    expect(undone?.doc.name).toBe('Test');
    expect(stack.canRedo()).toBe(true);
    const redone = stack.redo(undone!.doc);
    expect(redone?.doc.name).toBe('Renamed');
  });

  it('coalesces rapid edits that share a merge key', () => {
    const stack = new HistoryStack();
    const doc = createProjectDocument('Test');
    stack.push('Transform', doc, 'transform:x');
    stack.push('Transform', { ...doc, name: 'A' }, 'transform:x');
    expect(stack.log().length).toBe(1);
  });

  it('caps the stack size', () => {
    const stack = new HistoryStack(3);
    const doc = createProjectDocument('Test');
    for (let i = 0; i < 10; i++) stack.push(`edit ${i}`, doc);
    expect(stack.log().length).toBe(3);
  });
});

describe('scene factories', () => {
  it('creates a valid starter document', () => {
    const doc = createProjectDocument('Demo', createStarterScene());
    expect(doc.schema).toBe(1);
    expect(doc.entities.length).toBeGreaterThan(5);
    expect(doc.entities.some((e) => e.mesh.primitive === 'directionalLight')).toBe(true);
    expect(doc.entities.filter((e) => e.physics?.enabled).length).toBeGreaterThan(1);
    expect(doc.environment.toneMapping).toBe('ACES');
  });

  it('parents every starter entity under an existing parent', () => {
    const doc = createProjectDocument('Demo', createStarterScene());
    const ids = new Set(doc.entities.map((e) => e.id));
    for (const e of doc.entities) {
      if (e.parentId) expect(ids.has(e.parentId)).toBe(true);
    }
  });

  it('attaches component defaults per primitive kind', () => {
    expect(createEntity('directionalLight').light?.type).toBe('directional');
    expect(createEntity('character').physics?.character?.controller).toBe('thirdPerson');
    expect(createEntity('water').water?.enabled).toBe(true);
    expect(createEntity('terrain').terrain?.heights.length).toBe(129 * 129);
  });

  it('generates a normalised terrain heightmap', () => {
    const heights = generateTerrainHeights(16, 200);
    expect(heights.length).toBe(17 * 17);
    for (const h of heights) {
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(1);
    }
  });

  it('creates PBR materials with sane ranges', () => {
    const mat = makeMaterial('M');
    expect(mat.metallic).toBeGreaterThanOrEqual(0);
    expect(mat.metallic).toBeLessThanOrEqual(1);
    expect(mat.opacity).toBe(1);
    expect(mat.alphaMode).toBe('OPAQUE');
  });
});

describe('math helpers', () => {
  it('clamps and formats', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(0)).toBe('0 B');
  });

  it('produces unit quaternions from euler angles', () => {
    const q = eulerToQuat(0.3, 1.1, -0.4);
    const len = Math.hypot(q[0], q[1], q[2], q[3]);
    expect(len).toBeCloseTo(1, 5);
  });

  it('generates deterministic fractal noise', () => {
    expect(fbm(1.5, 2.5, 4)).toBeCloseTo(fbm(1.5, 2.5, 4), 10);
    const v = fbm(0.2, 0.9, 5);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(1);
  });
});

describe('workspace permissions', () => {
  it('maps roles to capabilities', () => {
    expect(can('owner', 'members:manage')).toBe(true);
    expect(can('editor', 'members:manage')).toBe(false);
    expect(can('viewer', 'project:write')).toBe(false);
    expect(can('agent', 'project:write')).toBe(true);
    expect(can(null, 'project:read')).toBe(false);
    expect(capabilitiesFor('editor')).toContain('project:write');
  });

  it('summarises capabilities for the UI', () => {
    expect(capabilitiesSummary('viewer')).toContain('read-only');
  });
});

describe('shader graph compiler', () => {
  const graph: ShaderGraph = {
    id: 'g1',
    name: 'Test',
    updatedAt: 0,
    nodes: [
      { id: 'out', type: 'pbrOutput', label: 'Out', x: 0, y: 0 },
      { id: 'c', type: 'color', label: 'Color', x: 0, y: 0, value: [0.2, 0.4, 0.6] },
      { id: 'm', type: 'float', label: 'Metallic', x: 0, y: 0, scalar: 0.9 },
      { id: 'mul', type: 'multiply', label: 'Mul', x: 0, y: 0 },
      { id: 'f1', type: 'float', label: 'A', x: 0, y: 0, scalar: 0.5 },
      { id: 'f2', type: 'float', label: 'B', x: 0, y: 0, scalar: 0.4 },
    ],
    edges: [
      { id: 'e1', from: 'c', fromPort: 'color', to: 'out', toPort: 'baseColor' },
      { id: 'e2', from: 'm', fromPort: 'value', to: 'out', toPort: 'metallic' },
      { id: 'e3', from: 'f1', fromPort: 'value', to: 'mul', toPort: 'a' },
      { id: 'e4', from: 'f2', fromPort: 'value', to: 'mul', toPort: 'b' },
      { id: 'e5', from: 'mul', fromPort: 'out', to: 'out', toPort: 'roughness' },
    ],
  };

  it('resolves direct links', () => {
    const compiled = compileGraph(graph);
    expect(compiled.baseColor).toEqual([0.2, 0.4, 0.6]);
    expect(compiled.metallic).toBeCloseTo(0.9);
    expect(compiled.connected.baseColor).toBe(true);
    expect(compiled.connected.opacity).toBe(false);
  });

  it('folds constant math nodes', () => {
    const compiled = compileGraph(graph);
    expect(compiled.roughness).toBeCloseTo(0.2, 5);
  });

  it('falls back to defaults without an output node', () => {
    const compiled = compileGraph({ ...graph, nodes: graph.nodes.filter((n) => n.type !== 'pbrOutput') });
    expect(compiled.baseColor).toEqual([0.72, 0.74, 0.78]);
  });
});

describe('agent bridge security', () => {
  let bridge: AgentBridge;
  let created = 0;
  let deleted: string[] = [];

  const host: BridgeHost = {
    getDocumentSummary: () => ({ id: 'p1', name: 'Test', entityCount: 3, updatedAt: Date.now(), assetCount: 0 }),
    listEntities: () => [],
    getEntity: () => null,
    selectEntity: () => undefined,
    setSelection: () => undefined,
    addEntity: () => {
      created++;
      return 'ent_new';
    },
    setTransform: () => undefined,
    updateEntity: () => undefined,
    deleteEntities: (ids) => {
      deleted = ids;
    },
    undo: () => undefined,
    redo: () => undefined,
    save: async () => ({ ok: true }),
    exportWeb: async () => ({ ok: true, fileName: 'build.zip' }),
    listAssets: () => [],
    screenshot: () => null,
    setTool: () => undefined,
    focusEntity: () => undefined,
    workspaceId: () => 'ws_test',
    projectId: () => 'p1',
  };

  beforeEach(() => {
    bridge = new AgentBridge();
    (bridge as unknown as { host: BridgeHost }).host = host;
    created = 0;
    deleted = [];
  });

  it('denies calls without an authenticated grant', async () => {
    const res = await bridge.call('scene.list');
    expect(res.ok).toBe(false);
    expect(res.status).toBe('denied');
  });

  it('denies actions outside the granted scopes', async () => {
    const grant = await bridge.createGrant({
      label: 'read only', workspaceId: 'ws_test', projectId: 'p1', scopes: ['scene:read'], ttlMinutes: 10, requireConfirmation: true,
    });
    await bridge.authenticate(grant.token);
    const allowed = await bridge.call('scene.list');
    expect(allowed.ok).toBe(true);
    const denied = await bridge.call('scene.add', { kind: 'box' });
    expect(denied.status).toBe('denied');
    expect(created).toBe(0);
  });

  it('requires human confirmation for destructive actions', async () => {
    const grant = await bridge.createGrant({
      label: 'writer', workspaceId: 'ws_test', projectId: 'p1', scopes: ['scene:write'], ttlMinutes: 10, requireConfirmation: true,
    });
    await bridge.authenticate(grant.token);
    const res = await bridge.call('scene.delete', { ids: ['a', 'b'] });
    expect(res.status).toBe('pending-confirmation');
    expect(res.nonce).toBeTruthy();
    expect(deleted).toEqual([]);

    // Agent cannot self-approve.
    const stillPending = await bridge.submitConfirmation(res.nonce!);
    expect(stillPending.status).toBe('pending-confirmation');

    // Only a human approval executes it.
    const approved = await bridge.confirmPending(res.nonce!, true);
    expect(approved.ok).toBe(true);
    expect(deleted).toEqual(['a', 'b']);
  });

  it('honours revocation', async () => {
    const grant = await bridge.createGrant({
      label: 'temp', workspaceId: 'ws_test', projectId: 'p1', scopes: ['scene:read'], ttlMinutes: 10, requireConfirmation: true,
    });
    await bridge.authenticate(grant.token);
    await bridge.revokeGrant(grant.id);
    const res = await bridge.call('scene.list');
    expect(res.status).toBe('denied');
  });

  it('rejects grants scoped to another workspace', async () => {
    const grant = await bridge.createGrant({
      label: 'other', workspaceId: 'ws_other', projectId: null, scopes: ['scene:read'], ttlMinutes: 10, requireConfirmation: true,
    });
    const auth = await bridge.authenticate(grant.token);
    expect(auth.ok).toBe(false);
  });

  it('rejects unknown actions', async () => {
    const grant = await bridge.createGrant({
      label: 'writer', workspaceId: 'ws_test', projectId: 'p1', scopes: ['scene:write'], ttlMinutes: 10, requireConfirmation: false,
    });
    await bridge.authenticate(grant.token);
    const res = await bridge.call('filesystem.read', { path: '/etc/passwd' });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Unknown action/);
  });
});

describe('physical sun model', () => {
  it('puts the sun overhead at noon and below the horizon at midnight', () => {
    const noon = computeSun({ timeOfDay: 12 });
    expect(noon.elevationDeg).toBeGreaterThan(85);
    expect(noon.dayFactor).toBeGreaterThan(0.9);
    const night = computeSun({ timeOfDay: 23.5 });
    expect(night.elevationDeg).toBeLessThan(0);
    expect(night.isNight).toBe(true);
    expect(night.lux).toBe(0);
  });

  it('reports illuminance in a physically plausible band', () => {
    const noon = computeSun({ timeOfDay: 12 });
    const dusk = computeSun({ timeOfDay: 18.2 });
    // Clear-sky noon is ~100 klux; a sun 2° above the horizon loses most of it.
    expect(noon.lux).toBeGreaterThan(70000);
    expect(noon.lux).toBeLessThan(120000);
    expect(dusk.lux).toBeLessThan(noon.lux * 0.2);
  });

  it('reddens the beam as the sun approaches the horizon', () => {
    const high = computeSun({ timeOfDay: 12 });
    const low = computeSun({ timeOfDay: 17.9 });
    const warmth = (c: [number, number, number]) => c[0] - c[2];
    expect(warmth(low.color)).toBeGreaterThan(warmth(high.color));
  });

  it('honours an anchored sun', () => {
    const anchored = computeSun({ timeOfDay: 3, anchor: true, elevation: 40, azimuth: 90 });
    expect(anchored.elevationDeg).toBeCloseTo(40, 5);
    expect(anchored.azimuthDeg).toBeCloseTo(90, 5);
    expect(anchored.toSun[0]).toBeCloseTo(0, 5);
    expect(anchored.toSun[1]).toBeGreaterThan(0.6);
  });

  it('maps air mass to ~1 at zenith and >30 near the horizon', () => {
    expect(airMass(90)).toBeCloseTo(1, 1);
    expect(airMass(1)).toBeGreaterThan(25);
  });

  it('converts kelvin to a normalised colour', () => {
    const warm = kelvinToColor(2700);
    const cool = kelvinToColor(9000);
    expect(Math.max(...warm)).toBeCloseTo(1, 5);
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(cool[2]).toBeGreaterThan(cool[0]);
  });
});

describe('water physics', () => {
  const water = { waveHeight: 0.25, waveLength: 12, windForce: 10, waveSpeed: 1 };

  it('produces a non-negative wave height that varies over space and time', () => {
    const a = waveHeightAt(0, 0, water, 0);
    const b = waveHeightAt(3.5, 1.2, water, 0.7);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(Math.abs(a - b)).toBeGreaterThan(0.001);
  });

  it('scales amplitude with waveHeight', () => {
    const small = waveHeightAt(2, 2, { ...water, waveHeight: 0.1 }, 1);
    const large = waveHeightAt(2, 2, { ...water, waveHeight: 0.4 }, 1);
    expect(large).toBeGreaterThan(small * 3);
  });

  it('floats a body whose density is below the fluid and sinks a dense one', () => {
    // Half-submerged: a body of exactly fluid density needs no net force.
    expect(buoyancyFactor(1000, 1000, 0.5)).toBeCloseTo(0.5, 5);
    // Wood floats: more lift than weight even part-submerged.
    expect(buoyancyFactor(400, 1000, 0.5)).toBeGreaterThan(1);
    // Steel sinks: even fully submerged there is not enough lift.
    expect(buoyancyFactor(7800, 1000, 1)).toBeLessThan(0.2);
  });

  it('clamps the submerged fraction', () => {
    expect(buoyancyFactor(1000, 1000, -2)).toBe(0);
    expect(buoyancyFactor(1000, 1000, 4)).toBeCloseTo(1, 5);
  });
});

describe('lighting presets', () => {
  it('every preset is a complete, physically consistent look', () => {
    expect(LIGHTING_PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const preset of LIGHTING_PRESETS) {
      expect(preset.id).toMatch(/^[a-z-]+$/);
      expect(preset.patch.sunKelvin).toBeGreaterThanOrEqual(1700);
      expect(preset.patch.sunLux).toBeGreaterThan(10000);
      expect(preset.patch.exposure).toBeGreaterThan(0);
      expect(preset.patch.autoExposure).toBe(true);
    }
  });

  it('golden hour is warmer and lower than noon', () => {
    const noon = findPreset('tropical-noon')!;
    const golden = findPreset('golden-hour')!;
    expect(golden.patch.sunElevation!).toBeLessThan(noon.patch.sunElevation!);
    expect(golden.patch.sunKelvin!).toBeLessThan(noon.patch.sunKelvin!);
  });

  it('resolves presets by id and by spoken name', () => {
    expect(findPreset('golden-hour')?.id).toBe('golden-hour');
    expect(findPreset('Golden Hour')?.id).toBe('golden-hour');
    expect(findPreset('nope')).toBeUndefined();
  });
});

describe('mechanical scene verification', () => {
  const base = () => createProjectDocument('V', createStarterScene());
  const add = (doc: ReturnType<typeof base>, kind: string, name: string, parentId?: string) =>
    doc.entities.push(
      createEntity(kind as never, { id: `e_${Math.random().toString(36).slice(2, 7)}`, name, ...(parentId ? { parentId } : {}) }),
    );

  it('rejects an empty parent node claimed as a tree', () => {
    const before = base();
    const doc = base();
    add(doc, 'empty', 'Tree 1');
    const checks = mechanicalChecks('add a tree in the garden', doc, before);
    const tree = checks.find((c) => c.label === 'tree has visible geometry');
    expect(tree?.ok).toBe(false);
    expect(tree?.detail).toMatch(/empty parents only/);
  });

  it('accepts a tree that actually has geometry', () => {
    const before = base();
    const doc = base();
    add(doc, 'cylinder', 'Tree Trunk', 'ent_ground');
    add(doc, 'sphere', 'Tree Canopy', 'ent_ground');
    const checks = mechanicalChecks('add a tree', doc, before);
    expect(checks.find((c) => c.label === 'tree has visible geometry')?.ok).toBe(true);
  });

  it('counts a parent as visible when only its child draws', () => {
    const before = base();
    const doc = base();
    doc.entities.push(createEntity('empty' as never, { id: 'p1', name: 'Tree Group' }));
    doc.entities.push(createEntity('sphere' as never, { id: 'c1', name: 'leaf blob', parentId: 'p1' }));
    const checks = mechanicalChecks('add a tree', doc, before);
    expect(checks.find((c) => c.label === 'tree has visible geometry')?.ok).toBe(true);
  });

  it('requires night lighting to really be night', () => {
    const doc = base();
    doc.environment.sunAnchor = true;
    doc.environment.sunElevation = 45;
    const checks = mechanicalChecks('make it night', doc, base());
    expect(checks.find((c) => c.label === 'scene is actually night')?.ok).toBe(false);
    doc.environment.sunElevation = 4;
    expect(mechanicalChecks('make it night', doc, base()).find((c) => c.label === 'scene is actually night')?.ok).toBe(true);
  });

  it('does not invent checks for a vague request', () => {
    const doc = base();
    const checks = mechanicalChecks('make the scene look nicer', doc, base());
    expect(checks.length).toBe(1);
    expect(checks[0].label).toBe('scene still has visible geometry');
    expect(checks[0].ok).toBe(true);
  });

  it('lets mechanics only lower the reviewer verdict', () => {
    const checks = [{ label: 'tree has visible geometry', ok: false, detail: 'nothing draws' }];
    const merged = mergeVerification(
      { satisfied: true, score: 90, missing: [], next: ['Add detail'], provider: 'test' },
      checks,
    );
    expect(merged.satisfied).toBe(false);
    expect(merged.score).toBe(0);
    expect(merged.checks?.length).toBe(1);
    expect(merged.checks?.[0].ok).toBe(false);
    expect(merged.missing.join(' ')).toMatch(/tree has visible geometry/);
    expect(merged.next[0]).toMatch(/^Fix:/);

    const emptyButRefused = mergeVerification(
      { satisfied: false, score: 62, missing: [], next: ['add grass'], provider: 'test' },
      [{ label: 'tree has visible geometry', ok: true, detail: '2 parts' }],
    );
    expect(emptyButRefused.satisfied).toBe(true);
    expect(emptyButRefused.score).toBe(62);

    // The always-on guard must not count as a requirement: one optional check
    // plus the guard must not average down to 50/100.
    const optional = mergeVerification(
      { satisfied: false, score: 100, missing: [], next: [], provider: 't' },
      [
        { label: 'scene still has visible geometry', ok: true, detail: '7' },
        { label: 'tree has visible geometry', ok: false, detail: 'nothing draws' },
      ],
    );
    expect(optional.score).toBe(0);

    const good = mergeVerification(
      { satisfied: false, score: 40, missing: ['too dark'], next: [], provider: 'test' },
      [{ label: 'scene still has visible geometry', ok: true, detail: '12' }],
    );
    expect(good.satisfied).toBe(false);
    expect(good.score).toBe(40);
  });
});
