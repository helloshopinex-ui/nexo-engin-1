import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { inferKind, library, type LibraryEntry } from '../state/libraryStore';
import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { Icon } from './Icons';
import { formatBytes, relativeTime } from '../engine/math';

const MODEL_ACCEPT = '.glb,.gltf,.obj,.stl,.ply,.fbx,.dae,.3ds';

/**
 * The 3D library: everything the user ever uploaded, kept in IndexedDB so it is
 * still there after a reload, another project, or a browser restart. Files can
 * be dropped anywhere on the panel, picked with the button, or dragged straight
 * into the viewport.
 */
export function LibraryPanel() {
  const state = useSyncExternalStore(
    (cb) => library.subscribe(cb),
    () => library.get(),
    () => library.get(),
  );
  const log = useEditor((s) => s.log);
  const toast = useEditor((s) => s.setToast);
  const { engine } = useEngine();
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void library.load();
    // "My models never disappear" is a promise the browser has to keep, so ask it
    // for persistent storage the first time the library is opened.
    void library.requestDurable();
  }, []);

  /**
   * The library shows *models*, and only models.
   *
   * No names, no file rows, no type filters: a card is the object itself, rendered
   * from its own bytes. Textures the pipeline makes (a photo's ground, for example)
   * are still stored and still usable through the asset panel — they are simply not
   * what this grid is for.
   */
  const entries = useMemo(() => state.entries.filter((e) => e.kind === 'model'), [state.entries]);

  const insert = useCallback(
    async (entry: LibraryEntry) => {
      if (!engine) return;
      if (entry.kind !== 'model') {
        log('info', 'library', `${entry.name} is a ${entry.kind}; it is stored but not a mesh.`);
        return;
      }
      const file = await library.readFile(entry);
      if (!file) {
        toast(`Could not read ${entry.name} from storage`, 'error');
        return;
      }
      const result = await engine.importModel(file);
      if (!result) {
        toast(`Could not parse ${entry.name}`, 'error');
        return;
      }
      // Frame it so the insert is always visible — a silent off-camera result is
      // not an insert.
      const root = result.meshes[0];
      if (root) engine.focusObject(root.uniqueId.toString());
      log('info', 'library', `Inserted ${entry.name} (${result.meshes.length} mesh(es))`);
      toast(`Inserted ${entry.name}`, 'success');
    },
    [engine, log, toast],
  );

  /**
   * Saves dropped or picked files.
   *
   * Any number of models, saved one after another so a large file cannot starve
   * the others, and each one is on disk (IndexedDB) before its thumbnail renders.
   * Non-models are ignored *visually* rather than reported as errors: this panel is
   * a model shelf, and a photo's ground texture belongs in the asset list.
   */
  const addFiles = useCallback(
    async (files: FileList | File[] | null) => {
      const list = files ? Array.from(files) : [];
      const models = list.filter((f) => inferKind(f.name.split('.').pop()?.toLowerCase() ?? '', f.type) === 'model');
      if (!models.length) {
        if (list.length) toast('The library stores 3D models (GLB, GLTF, OBJ, STL, PLY).', 'info');
        return;
      }
      let ok = 0;
      for (const file of models) {
        const entry = await library.addFile(file);
        if (entry) {
          ok += 1;
          // The library is global; `doc.assets` is the *project's* copy, so the
          // panel mirrors one record into the open project (deduped by id).
          const store = useEditor.getState();
          if (!store.doc.assets.some((a) => a.id === entry.id)) store.addAsset(entry);
          log('info', 'library', `Saved ${file.name} (${formatBytes(file.size)}) to the library`);
        }
      }
      if (ok) toast(`Added ${ok} model${ok === 1 ? '' : 's'} to the library`, 'success');
      else if (library.get().error) toast(library.get().error!, 'error');
    },
    [log, toast],
  );

  return (
    <div
      className="col"
      style={{ height: '100%', minHeight: 0, position: 'relative' }}
      data-testid="library-panel"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      <div className="row gap-4" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
        <span style={{ fontSize: 11, fontWeight: 650 }}>My models</span>
        <span className="dim" style={{ fontSize: 10 }} data-testid="library-count">
          {entries.length} {entries.length === 1 ? 'model' : 'models'}
        </span>
        <div className="grow" />
        <span
          className="dim"
          style={{ fontSize: 9.5 }}
          title={
            state.durable
              ? 'This browser granted persistent storage: the library survives reloads, restarts and cache clears.'
              : 'The browser has not granted persistent storage yet; models are still saved in this browser\'s database.'
          }
        >
          {state.durable ? '● saved on this device' : '○ device storage'}
          {state.usage && state.usage.quota > 0
            ? ` · ${formatBytes(state.usage.usage)} of ${formatBytes(state.usage.quota)}`
            : ''}
        </span>
        <button className="btn sm" onClick={() => inputRef.current?.click()} disabled={state.busy !== null}>
          {state.busy ? <span className="spinner" /> : <Icon.Upload size={12} />} Add models
        </button>
        <input
          ref={inputRef} type="file" multiple accept={MODEL_ACCEPT} style={{ display: 'none' }}
          aria-label="Upload 3D model files" onChange={(e) => void addFiles(e.target.files)}
        />
      </div>

      {state.error && (
        <div className="row" style={{ padding: '4px 8px', fontSize: 10.5, color: 'var(--warn, #d9a441)', gap: 6 }}>
          <Icon.Warning size={11} /> {state.error}
          <button className="icon-btn" style={{ width: 16, height: 16 }} onClick={() => library.dismissError()} aria-label="Dismiss">×</button>
        </div>
      )}

      {entries.length === 0 ? (
        <div className="empty-state" style={{ padding: 22, textAlign: 'center' }}>
          <Icon.CubeBox size={22} style={{ color: 'var(--text-4)' }} />
          <div style={{ fontSize: 12, fontWeight: 600, marginTop: 6 }}>
            {state.loaded ? 'No models yet' : 'Loading your models…'}
          </div>
          <div className="dim" style={{ fontSize: 10.5, marginTop: 3, lineHeight: 1.5 }}>
            Drop GLB, GLTF, OBJ, STL or PLY files anywhere in this panel.<br />
            Each model shows itself, stays on this device and is never deleted —<br />
            not by a reload, not by a restart.
          </div>
        </div>
      ) : (
        <div className="panel-body" style={{ padding: 8 }} data-testid="library-grid">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))', gap: 8 }}>
            {entries.map((entry) => (
              <div
                key={entry.id}
                className="card clickable"
                data-library-id={entry.id}
                data-library-name={entry.name}
                draggable
                // The card is the model: clicking inserts it, dragging drops it into
                // the viewport. No name is printed anywhere in the grid.
                title={`Insert this model · ${formatBytes(entry.size)} · saved ${relativeTime(entry.createdAt)}`}
                aria-label="Insert this model into the scene"
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-nexo-library', entry.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => void insert(entry)}
                style={{ position: 'relative', overflow: 'hidden', background: 'var(--bg-1)' }}
              >
                <div style={{ aspectRatio: '1 / 1', display: 'grid', placeItems: 'center', overflow: 'hidden' }}>
                  {entry.preview ? (
                    <img
                      src={entry.preview}
                      alt="3D model"
                      draggable={false}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  ) : (
                    <span style={{ color: 'var(--text-4)' }}>{kindIcon(entry.kind)}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {dragging && (
        <div
          style={{
            position: 'absolute', inset: 6, border: '1px dashed var(--accent)', borderRadius: 6,
            background: 'color-mix(in srgb, var(--accent) 8%, transparent)', display: 'grid', placeItems: 'center',
            pointerEvents: 'none', fontSize: 12, fontWeight: 600,
          }}
        >
          Drop to save in your library
        </div>
      )}
    </div>
  );
}

function kindIcon(kind: LibraryEntry['kind']) {
  if (kind === 'model') return <Icon.CubeBox size={20} />;
  if (kind === 'texture' || kind === 'hdr') return <Icon.Image size={20} />;
  if (kind === 'audio') return <Icon.Volume size={20} />;
  return <Icon.Folder size={20} />;
}
