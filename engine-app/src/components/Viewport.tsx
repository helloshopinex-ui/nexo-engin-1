import { useEffect, useRef, useState } from 'react';
import { useEngine } from '../engine/EngineProvider';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { QuickAddPalette } from './QuickAddPalette';
import { library } from '../state/libraryStore';
import { useHtmlGame } from '../state/htmlGameStore';
import { requestPhotoScene } from '../state/photoBus';
import { formatClock } from '../engine/math';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';

/**
 * Perspective / orthographic viewport with overlay HUD, navigation controls and
 * an orientation gizmo. All rendering happens in the engine; this component
 * only owns DOM overlays and the canvas lifecycle.
 */
export function Viewport({
  orthographic = false,
  visible = true,
}: {
  orthographic?: boolean;
  /**
   * The viewport is hidden (not unmounted) when another centre tool is open.
   *
   * Unmounting the canvas used to leave the engine rendering into a detached
   * element: every frame after that was black, and the "black viewport" bug came
   * back the first time the user opened the shader graph or the photo pipeline.
   * Keeping the element mounted and hiding it with CSS keeps the WebGL context,
   * the render loop and every post-process alive.
   */
  visible?: boolean;
}) {
  const { canvasRef, engine, bootError, frameSelection } = useEngine();
  const perf = useEditor((s) => s.perf);
  const isPlaying = useEditor((s) => s.isPlaying);
  const isPaused = useEditor((s) => s.isPaused);
  const tool = useEditor((s) => s.tool);
  const qualityNote = useEditor((s) => s.qualityNote);
  const engineBackend = useEditor((s) => s.engineBackend);
  const doc = useEditor((s) => s.doc);
  const [contextOpen, setContextOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  // Render health: if the loop stops advancing frames the HUD says so instead of
  // showing a black rectangle with no explanation.
  const [health, setHealth] = useState<'ok' | 'slow' | 'stalled'>('ok');
  useEffect(() => {
    if (!engine) return;
    // The renderer owns the recovery policy (it knows if frames are genuinely
    // frozen). The viewport only reports what it sees: no new frames for a
    // while means "slow or stalled", and the badge tells the user which.
    let last = -1;
    let quiet = 0;
    const id = window.setInterval(() => {
      const h = engine.getRenderHealth();
      const advanced = h.frameId !== last;
      last = h.frameId;
      if (advanced) quiet = 0;
      else if (!document.hidden) quiet += 1;
      const stalled = h.lastFrameAgoMs > 5000 && !document.hidden;
      setHealth(stalled ? 'stalled' : quiet >= 3 ? 'slow' : 'ok');
    }, 3000);
    return () => window.clearInterval(id);
  }, [engine]);
  const [cameraMode, setCameraMode] = useState<'perspective' | 'orthographic'>(orthographic ? 'orthographic' : 'perspective');
  const [dropActive, setDropActive] = useState(false);
  /** Pointer position of the in-flight drag, in viewport-relative pixels. */
  const [dropCursor, setDropCursor] = useState<{ x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  /**
   * Drop behaviour, in one place:
   *   image          → build a scene from that photo (the photo pipeline)
   *   .glb/.gltf/... → import the model
   *   library card   → insert the stored model
   * Everything dropped here is also saved to the 3D library, so the user never
   * has to find the file again.
   *
   * **Placement is pointer-exact.** `e.clientX/Y` is converted into canvas
   * coordinates, that screen point is turned into a world point by the engine
   * (mesh under the cursor → ground plane → water), and the entity is created at
   * that point. Nothing centres, nothing re-frames and nothing waits for an
   * import to finish before the object exists in the outliner: the entity is
   * registered against a model URL the moment the file is stored, so the left
   * list updates on the same frame as the drop.
   */
  const worldPointForDrop = (e: React.DragEvent): [number, number, number] => {
    const canvas = engine?.engine?.getRenderingCanvas();
    if (!engine || !canvas) return [0, 0, 0];
    const rect = canvas.getBoundingClientRect();
    // Canvas-relative CSS pixels — the same space `scene.pick` expects.
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
    // `pick`/`createPickingRay` want the engine's render size, not the CSS size,
    // because hardware scaling shrinks the backing buffer.
    const point = engine.worldPointFromScreen(x, y);
    if (!point) return [0, 0, 0];
    return [Number(point.x.toFixed(3)), Number(Math.max(0, point.y).toFixed(3)), Number(point.z.toFixed(3))];
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropActive(false);
    const store = useEditor.getState();
    const dropPoint = worldPointForDrop(e);
    const libraryId = e.dataTransfer.getData('application/x-nexo-library');

    const placeModel = async (entryId: string, name: string) => {
      const entry = library.get().entries.find((x) => x.id === entryId);
      if (!entry) {
        store.log('warn', 'library', 'That drag came from a library entry this session no longer has.');
        return null;
      }
      if (!engine) return null;
      const file = await library.readFile(entry);
      if (!file) {
        store.log('error', 'library', `Could not read ${entry.name} from storage.`);
        return null;
      }
      // The library blob is the model's *source of truth*. Storing it under a
      // stable object URL and pointing the entity at it means the entity loads
      // through SceneSync like any other model: saved, restored, editable and
      // listed — instead of being a raw mesh glued into the scene.
      const url = library.urlFor(entry.id);
      const id = store.insertModelAt({
        modelUrl: url,
        modelName: entry.name,
        name,
        position: dropPoint,
      });
      store.log(
        'info',
        'library',
        `Inserted ${entry.name} at ${dropPoint.map((n) => n.toFixed(2)).join(', ')}`,
      );
      store.setToast(`${entry.name} dropped`, 'success');
      return id;
    };

    if (libraryId) {
      await placeModel(libraryId, undefined as unknown as string);
      return;
    }

    const files = Array.from(e.dataTransfer.files ?? []);
    // An HTML file dropped on the viewport is a game to open, not a model to
    // import: hand it to the HTML surface, which runs it immediately.
    const html = files.find((f) => /\.html?$/i.test(f.name) || f.type === 'text/html');
    if (html) {
      const opened = await useHtmlGame.getState().upload(html);
      if (opened) return;
    }
    const image = files.find((f) => f.type.startsWith('image/') && !/\.(hdr|exr)$/i.test(f.name));
    if (image) {
      requestPhotoScene(image);
      store.setCenterMode('photo');
      return;
    }
    const models = files.filter((f) => /\.(glb|gltf|obj)$/i.test(f.name));
    // Images/files that are not models keep the old "just parse it" behaviour.
    for (const file of files) {
      if (models.includes(file)) continue;
      const entry = await library.addFile(file);
      if (entry) store.addAsset(entry);
    }
    // Each model dropped becomes its own entity at the same point (offset by a
    // hair so a multi-drop does not stack two identical models invisibly).
    let n = 0;
    for (const file of models) {
      const entry = await library.addFile(file);
      if (!entry) continue;
      store.addAsset(entry);
      const offset = n === 0 ? 0 : n * 0.6;
      n += 1;
      const point: [number, number, number] = [dropPoint[0] + offset, dropPoint[1], dropPoint[2] + offset];
      const url = library.urlFor(entry.id);
      store.insertModelAt({
        modelUrl: url,
        modelName: entry.name,
        name: file.name.replace(/\.[^.]+$/, ''),
        position: point,
      });
      store.log('info', 'library', `Dropped ${file.name} at ${point.map((v) => v.toFixed(2)).join(', ')}`);
    }
    if (models.length) store.setToast(`Dropped ${models.length} model${models.length > 1 ? 's' : ''}`, 'success');
  };

  useEffect(() => {
    if (!engine?.camera) return;
    if (cameraMode === 'orthographic') engine.camera.mode = 1;
    else engine.camera.mode = 0;
  }, [cameraMode, engine]);

  // The global shortcut hook dispatches this so the palette can be opened from
  // anywhere in the editor, exactly like the viewport button.
  useEffect(() => {
    const open = () => setAddOpen(true);
    window.addEventListener('nexo:quick-add', open);
    return () => window.removeEventListener('nexo:quick-add', open);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => engine?.resize());
    ro.observe(el);
    return () => ro.disconnect();
  }, [engine]);

  return (
    <div
      className="viewport"
      ref={containerRef}
      style={
        // `visibility`, not `display`: the canvas stays laid out and attached, so
        // the WebGL context, the render loop and the liveness watchdog all keep
        // running while another centre tool is open.
        visible ? undefined : { visibility: 'hidden', pointerEvents: 'none' }
      }
      aria-hidden={visible ? undefined : true}
      onContextMenu={(e) => {
        e.preventDefault();
        setContextOpen((v) => !v);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        const canvas = engine?.engine?.getRenderingCanvas();
        if (!dropActive) setDropActive(true);
        // A live marker under the pointer: the user can see *where* the model
        // will land before releasing, which is the whole point of dropping.
        if (canvas) {
          const rect = canvas.getBoundingClientRect();
          setDropCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDropActive(false);
      }}
      onDrop={(e) => void onDrop(e)}
    >
      {dropActive && (
        <div
          style={{
            position: 'absolute', inset: 8, zIndex: 30, border: '1px dashed var(--accent)', borderRadius: 6,
            background: 'color-mix(in srgb, var(--accent) 8%, transparent)',
            pointerEvents: 'none', fontSize: 12.5, fontWeight: 600, textAlign: 'center', padding: 16,
          }}
        >
          <div>Drop a 3D model to place it right here · Drop a photo to rebuild the scene from it</div>
          {dropCursor && (
            <div
              data-testid="drop-cursor-mark"
              style={{
                position: 'absolute',
                left: dropCursor.x,
                top: dropCursor.y,
                transform: 'translate(-50%, -50%)',
                width: 26, height: 26, borderRadius: '50%',
                border: '2px solid var(--accent)',
                boxShadow: '0 0 0 3px color-mix(in srgb, var(--accent) 25%, transparent)',
              }}
            />
          )}
        </div>
      )}
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="3D scene viewport"
        data-testid="viewport-canvas"
      />

      {bootError && (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: 24, background: 'rgba(6,7,10,0.92)' }}>
          <div className="card" style={{ maxWidth: 520, padding: 18 }}>
            <div className="row gap-6" style={{ color: 'var(--danger)', fontWeight: 650, marginBottom: 8 }}>
              <Icon.Warning size={16} /> Renderer failed to start
            </div>
            <p className="muted" style={{ margin: '0 0 10px', lineHeight: 1.6 }}>
              {bootError}
            </p>
            <p className="dim" style={{ margin: 0, lineHeight: 1.6 }}>
              Nexo needs WebGL2 or WebGPU. Enable hardware acceleration in your browser settings,
              or update to a current version of Chrome, Edge, Firefox or Safari.
            </p>
          </div>
        </div>
      )}

      <div className="viewport-overlay">
        {/* top-left: viewport label + stats */}
        <div className="vp-topleft">
          <div className="pill">
            <Icon.Camera size={12} />
            <span>{cameraMode === 'perspective' ? 'Perspective' : 'Orthographic'}</span>
            <span className="dim">·</span>
            <span className="mono" style={{ color: 'var(--text-3)' }}>{engineBackend?.toUpperCase() ?? '—'}</span>
          </div>
          {qualityNote && (
            <div className="pill mono" style={{ color: 'var(--text-3)' }}>{qualityNote}</div>
          )}
          {health === 'stalled' && (
            <div className="pill" style={{ borderColor: 'rgba(224,168,63,.55)', color: '#f0c877' }}>
              <Icon.Warning size={11} />
              Renderer stalled — recovering
            </div>
          )}
          {health === 'slow' && (
            <div className="pill" style={{ borderColor: 'rgba(255,255,255,.16)', color: 'var(--text-3)' }}>
              <Icon.Clock size={11} />
              Low frame rate · still rendering
            </div>
          )}
          {isPlaying && (
            <div className="pill" style={{ borderColor: 'rgba(224,86,95,.5)', color: '#ffb9bd' }}>
              <span className="dot" style={{ background: 'var(--danger)', boxShadow: '0 0 8px var(--danger)' }} />
              {isPaused ? 'PAUSED' : 'PLAYING'}
              <span className="dim">·</span>
              <span>{doc.entities.find((e) => e.physics?.character)?.name ?? 'Camera'}</span>
            </div>
          )}
        </div>

        {/* top-right: quick actions */}
        <div className="vp-topright">
          <button className="icon-btn" title="Frame selection (F)" aria-label="Frame selection" onClick={frameSelection}>
            <Icon.Focus size={14} />
          </button>
          <button
            className="icon-btn"
            title="Toggle perspective / orthographic"
            aria-label="Toggle projection"
            onClick={() => setCameraMode((m) => (m === 'perspective' ? 'orthographic' : 'perspective'))}
          >
            <Icon.Grid size={14} />
          </button>
          <button
            className="icon-btn"
            title="Reset camera"
            aria-label="Reset camera"
            onClick={() => {
              const cam = engine?.camera;
              if (!cam) return;
              cam.alpha = -Math.PI / 2.4;
              cam.beta = Math.PI / 3.4;
              cam.radius = 16;
              cam.setTarget(new Vector3(0, 1.2, 0));
            }}
          >
            <Icon.Refresh size={14} />
          </button>
        </div>

        {/* bottom-left: fps + tool */}
        <div className="vp-bottomleft">
          <div className="pill mono">
            <span style={{ color: perf && perf.fps > 50 ? 'var(--ok)' : perf && perf.fps > 28 ? 'var(--warn)' : 'var(--danger)' }}>
              {perf ? `${perf.fps.toFixed(0)} FPS` : '— FPS'}
            </span>
            <span className="dim">|</span>
            <span>{perf ? `${perf.frameMs.toFixed(1)} ms` : '—'}</span>
            <span className="dim">|</span>
            <span>{perf ? `${perf.drawCalls} dc` : '— dc'}</span>
          </div>
        </div>

        {/* bottom-right: axis + tool + time */}
        <div className="vp-bottomright">
          <div className="pill" style={{ textTransform: 'capitalize' }}>
            <Icon.Move size={11} />
            {tool}
          </div>
          <div className="pill mono">{formatClock(doc.environment.timeOfDay)} · {doc.environment.weather}</div>
          <AxisGizmo />
        </div>
      </div>

      {addOpen && <QuickAddPalette onClose={() => setAddOpen(false)} />}

      {!addOpen && (
        <button
          className="vp-add-btn"
          onClick={() => setAddOpen(true)}
          title="Add a node (Shift+A)"
          aria-label="Add node"
          data-nexo-action="quick-add"
        >
          <Icon.Plus size={13} />
          <span>Add</span>
        </button>
      )}

      {contextOpen && (
        <div
          style={{ position: 'absolute', top: 46, right: 12 }}
          className="card"
          onMouseLeave={() => setContextOpen(false)}
        >
          <div className="col" style={{ padding: 4, minWidth: 168 }}>
            {[
              ['Frame selection', () => frameSelection()],
              ['Toggle grid', () => useEditor.getState().toggleGrid()],
              ['Toggle snapping', () => useEditor.getState().toggleSnapping()],
              ['Add node…', () => setAddOpen(true)],
              ['Play / stop', () => useEditor.getState().setPlaying(!useEditor.getState().isPlaying)],
            ].map(([label, action]) => (
              <button
                key={label as string}
                className="btn ghost sm"
                style={{ justifyContent: 'flex-start' }}
                onClick={() => {
                  (action as () => void)();
                  setContextOpen(false);
                }}
              >
                {label as string}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Compact X/Y/Z orientation indicator driven by the live scene camera. */
function AxisGizmo() {
  const { engine } = useEngine();
  const [angles, setAngles] = useState({ alpha: 0, beta: 0 });
  useEffect(() => {
    const id = window.setInterval(() => {
      const cam = engine?.camera;
      if (cam) setAngles({ alpha: cam.alpha, beta: cam.beta });
    }, 120);
    return () => window.clearInterval(id);
  }, [engine]);
  const yaw = (angles.alpha * 180) / Math.PI;
  return (
    <svg width="58" height="58" viewBox="-32 -32 64 64" aria-label="Camera orientation" role="img" style={{ opacity: 0.9 }}>
      <circle cx="0" cy="0" r="27" fill="rgba(12,12,14,.74)" stroke="#232326" />
      <g transform={`rotate(${-yaw})`}>
        <line x1="0" y1="0" x2="17" y2="0" stroke="#e2504f" strokeWidth="2" strokeLinecap="round" />
        <text x="21" y="3.5" fill="#e2504f" fontSize="8" fontWeight="700">X</text>
        <line x1="0" y1="0" x2="0" y2="-17" stroke="#5fbf62" strokeWidth="2" strokeLinecap="round" />
        <text x="-2.5" y="-21" fill="#5fbf62" fontSize="8" fontWeight="700">Y</text>
        <line x1="0" y1="0" x2="-12" y2="12" stroke="#d9a25a" strokeWidth="2" strokeLinecap="round" />
        <text x="-20" y="18" fill="#d9a25a" fontSize="8" fontWeight="700">Z</text>
      </g>
    </svg>
  );
}
