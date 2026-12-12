import { useRef } from 'react';
import { AgentBridge, agentBridge } from './bridge';
import type { BridgeHost } from './bridge';
import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { useSession } from '../state/session';
import { saveCurrentProject } from '../state/save';
import { downloadBlob, exportWebBuild } from '../export/webExporter';
import { library } from '../state/libraryStore';
import { useShare } from '../state/shareStore';
import type { Entity, PrimitiveKind, Vec3 } from '../engine/types';

/**
 * Wires the automation bridge to the live editor store + engine.
 *
 * The host is the *only* place agent actions become editor mutations, which
 * keeps the privilege boundary in one auditable file: the bridge decides
 * whether an action is allowed, the host performs it through the same store
 * APIs the UI uses (so undo, autosave and validation all apply).
 */
export function installAgentHost(
  bridge: AgentBridge,
  hooks: {
    save: () => Promise<void>;
    exportWeb: () => Promise<{ ok: boolean; error?: string; fileName?: string }>;
    onOpenSettings?: () => void;
  },
) {
  const getEngine = (): ReturnType<typeof useEngine>['engine'] => {
    // Read the engine from the module-level registry exposed by EngineProvider.
    return (window as unknown as { __nexoEngine?: ReturnType<typeof useEngine>['engine'] }).__nexoEngine ?? null;
  };

  const host: BridgeHost = {
    getDocumentSummary() {
      const doc = useEditor.getState().doc;
      return {
        id: doc.id,
        name: doc.name,
        entityCount: doc.entities.length,
        updatedAt: doc.updatedAt,
        assetCount: doc.assets.length,
      };
    },
    listEntities() {
      return useEditor.getState().doc.entities.map((e: Entity) => ({
        id: e.id,
        name: e.name,
        parentId: e.parentId,
        visible: e.visible,
        mesh: e.mesh,
        tags: e.tags,
      }));
    },
    getEntity(id: string) {
      return useEditor.getState().doc.entities.find((e) => e.id === id) ?? null;
    },
    selectEntity(id) {
      useEditor.getState().select(id);
    },
    setSelection(id) {
      useEditor.getState().select(id);
    },
    addEntity(kind: PrimitiveKind, name?: string, position?: Vec3) {
      const state = useEditor.getState();
      // Validate the kind so an agent cannot inject arbitrary mesh builders.
      const allowed: PrimitiveKind[] = [
        'box', 'sphere', 'cylinder', 'plane', 'torus', 'cone', 'capsule', 'disc',
        'ground', 'empty', 'directionalLight', 'pointLight', 'spotLight', 'hemisphericLight',
        'camera', 'water', 'terrain', 'particleSystem', 'character', 'boxCollider',
      ];
      if (!allowed.includes(kind)) throw new Error(`Unsupported object kind "${kind}".`);
      const id = state.addEntity(kind);
      if (name) state.renameEntity(id, name);
      if (position) state.updateTransform(id, { position });
      return id;
    },
    addModel({ libraryId, modelUrl, name, position }: { libraryId?: string; modelUrl?: string; name?: string; position?: Vec3 }) {
      const state = useEditor.getState();
      let url = modelUrl ?? null;
      let label = name ?? 'Model';
      if (libraryId) {
        const entry = library.get().entries.find((e) => e.id === libraryId);
        if (!entry) throw new Error(`No library model with id "${libraryId}".`);
        url = library.urlFor(entry.id);
        label = name ?? entry.name;
      }
      if (!url) throw new Error('Provide either libraryId or modelUrl.');
      // Same store API the drop gesture uses, so an agent-placed model lands
      // exactly where it asked and shows up in the outliner like any other.
      return state.insertModelAt({ modelUrl: url, modelName: label, name: label, position: position ?? [0, 0, 0] });
    },
    async shareLink() {
      const share = useShare.getState();
      if (share.url) return share.url;
      return share.publish();
    },
    setTransform(id, patch) {
      const state = useEditor.getState();
      if (!state.doc.entities.some((e) => e.id === id)) throw new Error(`No object with id "${id}".`);
      for (const key of ['position', 'rotation', 'scale'] as const) {
        const v = patch[key];
        if (v && (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n)))) {
          throw new Error(`${key} must be an array of three finite numbers.`);
        }
        if (v) {
          // Clamp absurd values so an agent cannot destroy the scene numerically.
          patch[key] = v.map((n) => Math.max(-1e5, Math.min(1e5, n))) as Vec3;
        }
      }
      state.updateTransform(id, patch);
    },
    updateEntity(id, patch) {
      const safeKeys = ['name', 'visible', 'locked', 'tags'];
      const filtered: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) if (safeKeys.includes(k)) filtered[k] = v;
      if (!Object.keys(filtered).length) throw new Error('No editable properties in patch (allowed: name, visible, locked, tags).');
      useEditor.getState().updateEntity(id, filtered as Partial<Entity>);
    },
    deleteEntities(ids) {
      useEditor.getState().deleteEntities(ids);
    },
    undo() {
      useEditor.getState().undo();
    },
    redo() {
      useEditor.getState().redo();
    },
    async save() {
      try {
        await hooks.save();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    exportWeb: hooks.exportWeb,
    listAssets() {
      return useEditor.getState().doc.assets.map((a) => ({ id: a.id, name: a.name, kind: a.kind, size: a.size }));
    },
    screenshot() {
      return getEngine()?.screenshot() ?? null;
    },
    setTool(tool) {
      useEditor.getState().setTool(tool);
    },
    focusEntity(id) {
      getEngine()?.focusObject(id);
      useEditor.getState().select(id);
    },
    workspaceId() {
      return useSession.getState().workspace?.id ?? 'local';
    },
    projectId() {
      return useEditor.getState().doc.id;
    },
  };

  bridge.attachHost(host);
  return host;
}

/**
 * React entry point: attaches the bridge host once, wiring it to the real save
 * pipeline and the web exporter. Mounted by the editor route so automation also
 * works on a project that was just opened.
 */
export function useAgentHost() {
  const installed = useRef(false);
  if (!installed.current) {
    installed.current = true;
    installAgentHost(agentBridge, {
      save: async () => {
        const ok = await saveCurrentProject({ forceVersion: true, reason: 'Agent save' });
        if (!ok) throw new Error('Save failed — see the console for details.');
      },
      exportWeb: async () => {
        try {
          const result = await exportWebBuild({
            project: useEditor.getState().doc,
            onProgress: () => undefined,
          });
          downloadBlob(result.blob, result.fileName);
          return { ok: true, fileName: result.fileName };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
      onOpenSettings: () => window.dispatchEvent(new CustomEvent('nexo:open-settings')),
    });
  }
}
