import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { RenderingManager } from './RenderingManager';
import type { EngineBootInfo } from './RenderingManager';
import { useEditor } from '../state/editorStore';
import type { EditorTool, ProjectDocument } from './types';
import { mechanicalChecks, mergeVerification } from '../ai/verifyScene';

interface EngineContextValue {
  engine: RenderingManager | null;
  bootInfo: EngineBootInfo | null;
  bootError: string | null;
  canvasRef: (el: HTMLCanvasElement | null) => void;
  restart: (doc: ProjectDocument) => Promise<void>;
  frameSelection: () => void;
}

const EngineContext = createContext<EngineContextValue>({
  engine: null,
  bootInfo: null,
  bootError: null,
  canvasRef: () => undefined,
  restart: async () => undefined,
  frameSelection: () => undefined,
});

export function useEngine() {
  return useContext(EngineContext);
}

/**
 * Boots the Babylon engine on a canvas and keeps it in sync with the editor
 * store. All React → engine traffic goes through this bridge so the render loop
 * never depends on React re-renders.
 */
export function EngineProvider({ children }: { children: ReactNode }) {
  const [engine, setEngine] = useState<RenderingManager | null>(null);
  const [bootInfo, setBootInfo] = useState<EngineBootInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const canvasEl = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<RenderingManager | null>(null);
  const booting = useRef(false);

  const log = useEditor((s) => s.log);
  const setPerf = useEditor((s) => s.setPerf);
  const select = useEditor((s) => s.select);
  const setEngineBackend = useEditor((s) => s.setEngineBackend);
  const setFeatureStatus = useEditor((s) => s.setFeatureStatus);

  const boot = useCallback(async () => {
    const canvas = canvasEl.current;
    if (!canvas || booting.current || engineRef.current) return;
    booting.current = true;
    setBootError(null);
    try {
      const doc = useEditor.getState().doc;
      const mgr = await RenderingManager.boot(canvas, doc);
      engineRef.current = mgr;
      (window as unknown as { __nexoEngine?: RenderingManager }).__nexoEngine = mgr;
      // Debug/testing handle to the editor store (same object React uses).
      // Cheap, read-only in practice, and the local QA harness drives the
      // editor through it exactly like the UI does.
      (window as unknown as { __nexoStore?: unknown }).__nexoStore = useEditor;
      (window as unknown as { __nexoVerify?: unknown }).__nexoVerify = { mechanicalChecks, mergeVerification };
      (window as unknown as { __nexoSetEnv?: unknown }).__nexoSetEnv = (patch: Record<string, unknown>) =>
        useEditor.getState().updateEnvironment(patch as never);
      setEngine(mgr);
      setBootInfo(mgr.bootInfo);
      setEngineBackend(mgr.bootInfo?.backend ?? 'webgl2');
      setFeatureStatus(mgr.postfx.getStatus());

      mgr.events.on('console', ({ level, source, message }) => log(level, source, message));
      mgr.events.on('perf', (sample) => setPerf(sample));
      mgr.events.on('selection', (id) => {
        const state = useEditor.getState();
        if (state.primaryId !== id) select(id);
      });
      mgr.events.on('quality', ({ quality, scale, reason }) => {
        useEditor.getState().setQualityNote(`${quality.toUpperCase()} · ${Math.round(scale * 100)}% res · ${reason}`);
        useEditor.getState().setFeatureStatus(mgr.postfx.getStatus());
      });
      mgr.events.on('error', (message) => log('error', 'engine', message));
      // Auto-heal: the render loop recovered from an error — tell the user
      // instead of silently changing the look.
      mgr.events.on('renderRecovered', ({ attempt, reason }) => {
        const state = useEditor.getState();
        log('warn', 'engine', `Recovered the viewport (attempt ${attempt}): ${reason}`);
        state.setToast(
          attempt > 1
            ? 'Viewport recovered — advanced effects were reduced to keep it rendering.'
            : 'Viewport recovered — a heavy effect was disabled.',
          'info',
        );
      });

      // Canvas pointer picking → store selection.
      const onPointerUp = (ev: PointerEvent) => {
        const state = useEditor.getState();
        if (state.isPlaying) return;
        if (ev.button !== 0) return;
        const rect = canvas.getBoundingClientRect();
        const id = mgr.pick(ev.clientX - rect.left, ev.clientY - rect.top);
        const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
        if (id) {
          state.select(id, additive);
        } else if (!additive) {
          state.select(null);
        }
      };
      canvas.addEventListener('pointerup', onPointerUp);

      const onFrame = () => mgr.frameSelection();
      window.addEventListener('nexo:frame', onFrame);
      cleanupFns.current.push(() => window.removeEventListener('nexo:frame', onFrame));

      const onSaveEvent = () => window.dispatchEvent(new CustomEvent('nexo:request-save'));
      window.addEventListener('nexo:save', onSaveEvent);
      cleanupFns.current.push(() => window.removeEventListener('nexo:save', onSaveEvent));

      // Keep the engine's persisted camera pose in sync (throttled).
      const interval = window.setInterval(() => {
        const cam = mgr.camera;
        if (!cam) return;
        const doc = useEditor.getState().doc;
        doc.editor.cameraPosition = [
          cam.position.x,
          cam.position.y,
          cam.position.z,
        ];
        doc.editor.cameraTarget = [cam.target.x, cam.target.y, cam.target.z];
      }, 4000);
      mgr.events.on('ready', () => undefined);
      cleanupFns.current.push(() => window.clearInterval(interval), () => canvas.removeEventListener('pointerup', onPointerUp));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setBootError(message);
      log('error', 'engine', message);
    } finally {
      booting.current = false;
    }
  }, [log, select, setEngineBackend, setFeatureStatus, setPerf]);

  const cleanupFns = useRef<(() => void)[]>([]);

  const canvasRef = useCallback(
    (el: HTMLCanvasElement | null) => {
      canvasEl.current = el;
      if (el) void boot();
    },
    [boot],
  );

  // Document → engine synchronisation.
  const doc = useEditor((s) => s.doc);
  const tool = useEditor((s) => s.tool);
  const toolSpace = useEditor((s) => s.toolSpace);
  const primaryId = useEditor((s) => s.primaryId);
  const gridVisible = useEditor((s) => s.gridVisible);
  const isPlaying = useEditor((s) => s.isPlaying);
  const quality = useEditor((s) => s.doc.renderer.quality);
  const resolutionScale = useEditor((s) => s.doc.renderer.resolutionScale);

  useEffect(() => {
    const mgr = engineRef.current;
    if (!mgr) return;
    mgr.applyDocument(doc);
    setFeatureStatus(mgr.postfx.getStatus());
  }, [doc, setFeatureStatus]);

  useEffect(() => {
    const mgr = engineRef.current;
    if (!mgr) return;
    mgr.setTool(tool as EditorTool);
  }, [tool]);

  useEffect(() => {
    const mgr = engineRef.current;
    mgr?.setTransformMode(toolSpace);
  }, [toolSpace]);

  useEffect(() => {
    const mgr = engineRef.current;
    if (!mgr) return;
    mgr.select(primaryId);
  }, [primaryId]);

  // Auto-frame: anything created (by the user or by the AI) is flown to, so the
  // viewport never sits on an empty corner wondering where the object went.
  const focusRequest = useEditor((s) => s.focusRequest);
  const appliedFocus = useRef<number>(0);
  useEffect(() => {
    const mgr = engineRef.current;
    if (!mgr || !focusRequest) return;
    if (focusRequest.at === appliedFocus.current) return;
    appliedFocus.current = focusRequest.at;
    // The mesh is created by the document sync effect; wait one frame for it.
    const raf = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => mgr.frameEntity(focusRequest.id));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusRequest]);

  useEffect(() => {
    engineRef.current?.setGridVisible(gridVisible);
  }, [gridVisible]);

  useEffect(() => {
    const mgr = engineRef.current;
    if (!mgr) return;
    mgr.applyQuality(quality, 'settings change');
  }, [quality, resolutionScale]);

  useEffect(() => {
    const mgr = engineRef.current;
    if (!mgr) return;
    if (isPlaying) {
      void mgr.play(useEditor.getState().playMode);
    } else {
      mgr.stop();
    }
  }, [isPlaying]);

  // Gizmo drag → document (poll while a gizmo is attached and the pointer moves).
  useEffect(() => {
    const mgr = engineRef.current;
    if (!mgr) return;
    const handler = () => {
      if (document.pointerLockElement) return;
      const commit = mgr.commitGizmoTransform();
      if (!commit) return;
      const state = useEditor.getState();
      const entity = state.doc.entities.find((e) => e.id === commit.entityId);
      if (!entity) return;
      const same =
        entity.transform.position.every((v, i) => Math.abs(v - commit.position[i]) < 1e-4) &&
        entity.transform.rotation.every((v, i) => Math.abs(v - commit.rotation[i]) < 1e-4) &&
        entity.transform.scale.every((v, i) => Math.abs(v - commit.scale[i]) < 1e-4);
      if (same) return;
      state.updateTransform(commit.entityId, {
        position: commit.position,
        rotation: commit.rotation,
        scale: commit.scale,
      }, `gizmo:${commit.entityId}`);
    };
    const interval = window.setInterval(handler, 220);
    cleanupFns.current.push(() => window.clearInterval(interval));
    return () => window.clearInterval(interval);
  }, []);

  // Shift key drives gizmo snapping.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Shift') window.__nexoShift = true;
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Shift') window.__nexoShift = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const fn of cleanupFns.current) fn();
      cleanupFns.current = [];
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  const restart = useCallback(async (nextDoc: ProjectDocument) => {
    const mgr = engineRef.current;
    const canvas = canvasEl.current;
    if (!mgr || !canvas) return;
    mgr.dispose();
    engineRef.current = null;
    setEngine(null);
    const fresh = await RenderingManager.boot(canvas, nextDoc);
    engineRef.current = fresh;
    setEngine(fresh);
    setBootInfo(fresh.bootInfo);
    setEngineBackend(fresh.bootInfo?.backend ?? 'webgl2');
  }, [setEngineBackend]);

  const frameSelection = useCallback(() => {
    engineRef.current?.frameSelection();
  }, []);

  return (
    <EngineContext.Provider value={{ engine, bootInfo, bootError, canvasRef, restart, frameSelection }}>
      {children}
    </EngineContext.Provider>
  );
}
