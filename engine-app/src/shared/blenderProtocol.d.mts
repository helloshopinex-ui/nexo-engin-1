/** Types for `blenderProtocol.mjs` (the bridge and the Studio share the runtime object). */

export type BlenderArgType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';

export interface BlenderArgSpec {
  name: string;
  type: BlenderArgType;
  required?: boolean;
  min?: number;
  max?: number;
  enum?: readonly string[];
  maxItems?: number;
  items?: BlenderArgType;
  description: string;
}

export interface BlenderCommandSpec {
  name: string;
  group: string;
  summary: string;
  destructive?: boolean;
  writesFile?: boolean;
  args: readonly BlenderArgSpec[];
  requires?: readonly string[];
}

export declare const BLENDER_COMMANDS: readonly BlenderCommandSpec[];
export declare const BLENDER_COMMAND_NAMES: readonly string[];
export declare function blenderCommand(name: string): BlenderCommandSpec | undefined;
export declare function validateBlenderArgs(
  name: string,
  raw: Record<string, unknown> | null | undefined,
): { ok: true; args: Record<string, unknown>; clamped: string[] } | { ok: false; problems: string[] };
export declare function isSafeFileName(name: string, extensions: readonly string[]): boolean;
