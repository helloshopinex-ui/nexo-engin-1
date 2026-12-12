import { describe, expect, it } from 'vitest';
import {
  BLENDER_COMMANDS,
  blenderCommand,
  isSafeFileName,
  validateBlenderArgs,
} from '../shared/blenderProtocol.mjs';

/**
 * The protocol table is the security boundary: if a command is not here it cannot
 * reach `bpy`, and if an argument is not validated here it can. These tests pin
 * the properties the bridge and the add-on both rely on.
 */
describe('command table', () => {
  it('covers the operations the integration promises', () => {
    const names = BLENDER_COMMANDS.map((c) => c.name);
    for (const required of [
      'scene.inspect',
      'object.create',
      'object.transform',
      'object.delete',
      'material.create',
      'modifier.add',
      'uv.unwrap',
      'asset.export',
      'asset.import',
      'rig.humanoid',
      'rig.skin',
      'anim.action',
      'render.preview',
      'project.save',
      'project.open',
    ]) {
      expect(names, `missing ${required}`).toContain(required);
    }
  });

  it('marks exactly the destructive operations as destructive', () => {
    const destructive = BLENDER_COMMANDS.filter((c) => c.destructive).map((c) => c.name).sort();
    // Deleting and opening a project replace user work; nothing else does.
    expect(destructive).toEqual(['object.delete', 'project.open']);
  });

  it('gives every command a summary and a group', () => {
    for (const command of BLENDER_COMMANDS) {
      expect(command.summary.length).toBeGreaterThan(10);
      expect(command.group).toBeTruthy();
    }
  });

  it('has no duplicate names', () => {
    const names = BLENDER_COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('validateBlenderArgs', () => {
  it('rejects unknown commands', () => {
    const result = validateBlenderArgs('system.exec', { code: 'print(1)' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatch(/Unknown command/);
  });

  it('drops unknown arguments so nothing is smuggled to bpy', () => {
    const result = validateBlenderArgs('object.create', {
      kind: 'cube',
      __proto__: { polluted: true },
      pythonCode: 'import os',
      name: 'Box',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Object.keys(result.args).sort()).toEqual(['kind', 'name']);
      expect('pythonCode' in result.args).toBe(false);
    }
  });

  it('enforces required arguments', () => {
    const result = validateBlenderArgs('object.transform', {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems.join(' ')).toMatch(/name.*required/);
  });

  it('enforces enums', () => {
    const result = validateBlenderArgs('object.create', { kind: 'dodecahedron' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatch(/kind/);
  });

  it('clamps numbers into their declared range', () => {
    const result = validateBlenderArgs('render.preview', { width: 999999, height: 1, samples: 0 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.args.width).toBe(3840);
      expect(result.args.height).toBe(64);
      expect(result.args.samples).toBe(1);
      expect(result.clamped.length).toBe(3);
    }
  });

  it('rounds integer arguments', () => {
    const result = validateBlenderArgs('modifier.add', { name: 'Box', type: 'SUBSURF', levels: 2.7 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.args.levels).toBe(3);
  });

  it('validates array element types', () => {
    const bad = validateBlenderArgs('object.transform', { name: 'Box', position: ['x', 'y', 'z'] });
    expect(bad.ok).toBe(false);
    const good = validateBlenderArgs('object.transform', { name: 'Box', position: [1, 2, 3] });
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.args.position).toEqual([1, 2, 3]);
  });

  it('trims oversized arrays rather than rejecting them silently', () => {
    const result = validateBlenderArgs('object.select', {
      names: Array.from({ length: 500 }, (_, i) => `o${i}`),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect((result.args.names as string[]).length).toBe(200);
      expect(result.clamped.join(' ')).toMatch(/trimmed/);
    }
  });

  it('accepts a valid destructive request (approval is the bridge job, not this one)', () => {
    const result = validateBlenderArgs('object.delete', { names: ['Fence'] });
    expect(result.ok).toBe(true);
    expect(blenderCommand('object.delete')?.destructive).toBe(true);
  });
});

describe('isSafeFileName', () => {
  it('accepts plain names with an allowed extension', () => {
    expect(isSafeFileName('coastal-road.glb', ['.glb'])).toBe(true);
    expect(isSafeFileName('preview.png', ['.png'])).toBe(true);
  });

  it('refuses traversal, absolute paths and separators', () => {
    for (const bad of ['../etc/passwd.glb', 'a/b.glb', 'a\\b.glb', '/tmp/x.glb', '..glb', '', '.hidden.glb']) {
      expect(isSafeFileName(bad, ['.glb']), bad).toBe(false);
    }
  });

  it('refuses NUL bytes and absurd lengths', () => {
    expect(isSafeFileName('a\0.glb', ['.glb'])).toBe(false);
    expect(isSafeFileName(`${'a'.repeat(200)}.glb`, ['.glb'])).toBe(false);
  });

  it('enforces the extension when one is required', () => {
    expect(isSafeFileName('notes.txt', ['.glb'])).toBe(false);
    expect(isSafeFileName('NOTES.TXT', ['.txt'])).toBe(true);
  });
});
