/**
 * Builds the `RunnerContext` the AI store needs from the live editor + engine.
 * This is the only place where the browser-side tool runner touches the engine.
 */
import { useEditor } from '../state/editorStore';
import { LocalProjectStore } from '../storage/projectStore';
import { saveCurrentProject } from '../state/save';
import { useSession } from '../state/session';
import { digestScene } from './digest';
import { aiClient } from './client';
import * as bridge from '../blender/bridgeClient';
import { BLENDER_COMMANDS } from '../shared/blenderProtocol.mjs';
import { executeTool, type ToolContext } from './tools';
import { runProgram, type CallResult, type ProgramRun } from './runner';
import type { ToolCall } from './client';
import type { RunnerContext } from '../state/aiStore';

function workspaceStore(): LocalProjectStore | null {
  const { workspace, user } = useSession.getState();
  if (!workspace || !user) return null;
  return new LocalProjectStore(workspace.id, user.id);
}

function screenshot(): string | null {
  const engine = (window as unknown as { __nexoEngine?: { screenshot?: () => string | null } }).__nexoEngine;
  try {
    // The viewport CSS size is already modest; the model downsamples internally.
    return engine?.screenshot?.() ?? null;
  } catch {
    return null;
  }
}

export function createToolContext(): ToolContext {
  return {
    screenshot,
    // Blender work happens on the local AI server (headless bpy); the browser
    // only asks for it and then loads the returned GLB like any other asset.
    blenderBuild: async (input) => {
      try {
        const res = await aiClient.blenderBuild(input);
        return res;
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    blenderTemplates: async () => {
      try {
        const res = await aiClient.blenderStatus();
        return { ok: Boolean(res.ok), templates: res.templates ?? [], blender: res.blender, error: res.error };
      } catch (err) {
        return { ok: false, templates: [], error: err instanceof Error ? err.message : String(err) };
      }
    },
    /**
     * Live Blender (the session the user paired from Studio).
     *
     * The bridge is discovered on each call rather than cached at load: a user can
     * start the bridge after opening Studio, and a cached "unavailable" would keep
     * lying for the rest of the session. Every failure path returns the real reason
     * so the agent can tell the user what to do (start the bridge / connect the
     * add-on / pair) instead of inventing success.
     */
    blenderLive: {
      available: async () => {
        const found = await bridge.probeBridge();
        if (!found) return { ok: false, connected: false, reason: 'The NEXO Local Bridge is not running (npm run bridge).' };
        const connected = Boolean(found.status.blender?.connected);
        return {
          ok: true,
          connected,
          version: connected ? (found.status.blender as { version?: string }).version ?? null : null,
          reason: connected ? undefined : 'The bridge is up, but no Blender session is paired.',
        };
      },
      commands: async () => {
        const found = await bridge.probeBridge();
        if (!found) return { ok: false, commands: [], error: 'The NEXO Local Bridge is not running.' };
        const endpoint = found.endpoint;
        return {
          ok: true,
          commands: (BLENDER_COMMANDS as unknown as Record<string, unknown>[]).map((c) => ({
            name: c.name,
            summary: c.summary,
            destructive: Boolean(c.destructive),
            args: c.args,
          })),
          endpoint: endpoint.base,
        };
      },
      call: async (command: string, args: Record<string, unknown>) => {
        const found = await bridge.probeBridge();
        if (!found) return { ok: false, error: 'The NEXO Local Bridge is not running. Start it with `npm run bridge`.' };
        const endpoint = found.endpoint;
        if (!bridge.readToken(endpoint.key)) {
          return { ok: false, error: 'Studio is not paired with Blender yet. Open the Blender tab and approve the connection.' };
        }
        const { status, body } = await bridge.call(endpoint, command, args);
        if (status === 428) {
          return {
            ok: false,
            needsApproval: true,
            approvalId: body.approvalId,
            error: body.error ?? 'This needs the user to approve it.',
          };
        }
        if (!body.ok) return { ok: false, error: body.error ?? `Blender call failed (${status}).` };
        const asset = body.asset;
        return {
          ok: true,
          result: body.result,
          durationMs: body.durationMs,
          fileName: asset?.fileName,
          assetUrl: asset ? bridge.assetUrl(endpoint, asset) : undefined,
        };
      },
      assetUrl: (fileName: string) => {
        // Synchronous by contract: the endpoint list is derived from the page URL,
        // and the asset path shape is fixed by the bridge.
        const endpoint = bridge.endpoints()[0];
        return bridge.assetUrl(endpoint, {
          kind: fileName.toLowerCase().endsWith('.png') ? 'renders' : 'exports',
          fileName,
          size: 0,
          modifiedAt: 0,
          url: `/api/bridge/asset/${fileName.toLowerCase().endsWith('.png') ? 'renders' : 'exports'}/${encodeURIComponent(fileName)}`,
        });
      },
    },
    save: async () => {
      const ok = await saveCurrentProject({ reason: 'AI save' });
      return ok ? { ok: true } : { ok: false, error: 'Save failed — see the console panel.' };
    },
    exportWeb: async () => {
      // Export is driven by the UI dialog (it needs the user's format choices).
      const trigger = (window as unknown as { __nexoExport?: () => { ok: boolean; error?: string; fileName?: string } }).__nexoExport;
      if (!trigger) return { ok: false, error: 'Open Export from the top bar first — the AI cannot start a build on its own.' };
      return trigger();
    },
    isPlaying: () => useEditor.getState().isPlaying,
    setPlaying: (playing) => useEditor.getState().setPlaying(playing),
    focus: (id) => {
      if (!id) return;
      useEditor.getState().select(id);
      (window as unknown as { __nexoEngine?: { focusObject?: (id: string) => void } }).__nexoEngine?.focusObject?.(id);
    },
    versions: async () => {
      const store = workspaceStore();
      if (!store) return [];
      const { doc } = useEditor.getState();
      const list = await store.versions(doc.id);
      return list.map((v: { version: number; label: string; createdAt: number }) => ({ id: String(v.version), label: v.label, createdAt: v.createdAt }));
    },
    restoreVersion: async (versionId) => {
      const store = workspaceStore();
      if (!store) return { ok: false, error: 'No active workspace.' };
      const { doc } = useEditor.getState();
      const restored = await store.restoreVersion(doc.id, Number(versionId));
      if (!restored) return { ok: false, error: `No version ${versionId}` };
      useEditor.getState().resetDocument(restored);
      return { ok: true };
    },
  };
}

/** Saves a labelled version snapshot so any AI run can be rolled back. */
async function snapshot(): Promise<string | null> {
  const label = `Before AI edit · ${new Date().toLocaleTimeString()}`;
  const ok = await saveCurrentProject({ forceVersion: true, reason: label });
  return ok ? label : null;
}

export function createRunnerContext(): RunnerContext {
  const tools = createToolContext();
  return {
    digest: () => digestScene(useEditor.getState().doc),
    snapshotDoc: () => {
      try {
        return JSON.parse(JSON.stringify(useEditor.getState().doc));
      } catch {
        return null;
      }
    },
    screenshot,
    snapshot,
    execute: async (calls: ToolCall[], approved: Set<string>, onProgress: (i: number, r: CallResult) => void): Promise<ProgramRun> => {
      return runProgram(calls, tools, { approved, onProgress });
    },
  };
}

export { executeTool };
