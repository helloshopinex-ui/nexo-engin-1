import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { Icon } from './Icons';
import { EmptyState, NumberField, Sparkline } from './ui';
import { cloud } from '../cloud/cloudClient';
import { downloadBlob } from '../export/webExporter';
import { formatBytes, relativeTime } from '../engine/math';
import { PRIMITIVE_KINDS } from '../engine/types';
import type { AssetRecord, ConsoleLevel, PrimitiveKind } from '../engine/types';

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

export function ConsolePanel() {
  const consoleEntries = useEditor((s) => s.console);
  const clearConsole = useEditor((s) => s.clearConsole);
  const [filter, setFilter] = useState('');
  const [levels, setLevels] = useState<Record<ConsoleLevel, boolean>>({ log: true, info: true, warn: true, error: true });
  const [command, setCommand] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const { engine } = useEngine();

  const filtered = consoleEntries.filter(
    (e) => levels[e.level] && (!filter || e.message.toLowerCase().includes(filter.toLowerCase())),
  );

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [filtered.length]);

  const runCommand = () => {
    const line = command.trim();
    if (!line) return;
    const log = useEditor.getState().log;
    log('info', 'console', `> ${line}`);
    const state = useEditor.getState();
    try {
      const [cmd, ...rest] = line.split(/\s+/);
      switch (cmd) {
        case 'help':
          log('info', 'console', [
            'Commands:',
            '  add <kind> [name]        add an object (box, sphere, terrain, directionalLight…)',
            '  select <name|id>         select an object',
            '  delete <name|id>         delete an object',
            '  move <name> <x> <y> <z>  set position',
            '  quality <low|medium|high|ultra>   apply a graphics preset',
            '  time <0-24>              set time of day',
            '  weather <clear|rain|snow|fog|storm>',
            '  stats                    print renderer statistics',
            '  undo / redo / save / play / stop',
            '  clear',
            '  eval <js>                evaluate JS with read-only access to the scene doc',
          ].join('\n'));
          break;
        case 'add': {
          const kind = (rest[0] ?? 'box') as PrimitiveKind;
          if (!(PRIMITIVE_KINDS as readonly string[]).includes(kind)) throw new Error(`Unknown object kind "${rest[0]}". Try: ${PRIMITIVE_KINDS.join(', ')}`);
          // Re-read the store after the reducer ran so the rename applies to the live document.
          const id = useEditor.getState().addEntity(kind);
          if (rest[1]) useEditor.getState().renameEntity(id, rest.slice(1).join(' '));
          log('info', 'console', `created ${kind} (${id})`);
          break;
        }
        case 'select': {
          const q = rest.join(' ').toLowerCase();
          const ent = useEditor.getState().doc.entities.find((e) => e.id === q || e.name.toLowerCase() === q);
          if (!ent) throw new Error(`No object matching "${rest.join(' ')}"`);
          state.select(ent.id);
          log('info', 'console', `selected ${ent.name}`);
          break;
        }
        case 'delete': {
          const q = rest.join(' ').toLowerCase();
          const ent = state.doc.entities.find((e) => e.id === q || e.name.toLowerCase() === q);
          if (!ent) throw new Error(`No object matching "${rest.join(' ')}"`);
          state.deleteEntities([ent.id]);
          log('info', 'console', `deleted ${ent.name}`);
          break;
        }
        case 'move': {
          const q = rest[0]?.toLowerCase();
          const ent = state.doc.entities.find((e) => e.id === q || e.name.toLowerCase() === q);
          if (!ent) throw new Error(`No object matching "${rest[0]}"`);
          const [x, y, z] = rest.slice(1).map(Number);
          state.updateTransform(ent.id, { position: [x || 0, y || 0, z || 0] });
          log('info', 'console', `moved ${ent.name} to ${x}, ${y}, ${z}`);
          break;
        }
        case 'quality': {
          state.updateRenderer({ quality: (rest[0] ?? 'high') as never });
          log('info', 'console', `quality preset → ${rest[0]}`);
          break;
        }
        case 'time':
          state.updateEnvironment({ timeOfDay: Math.max(0, Math.min(24, Number(rest[0]) || 12)) });
          break;
        case 'weather':
          state.updateEnvironment({ weather: (rest[0] ?? 'clear') as never });
          break;
        case 'stats': {
          const p = state.perf;
          log('info', 'console', p
            ? `fps ${p.fps} · ${p.frameMs}ms · draw calls ${p.drawCalls} · meshes ${p.activeMeshes} · texture ${p.textures} · heap ${p.heapMB}MB`
            : 'No performance samples yet — wait a moment and retry.');
          break;
        }
        case 'undo': state.undo(); break;
        case 'redo': state.redo(); break;
        case 'save': window.dispatchEvent(new CustomEvent('nexo:save')); break;
        case 'play': state.setPlaying(true); engine?.play(); break;
        case 'stop': state.setPlaying(false); engine?.stop(); break;
        case 'clear': state.clearConsole(); break;
        case 'eval': {
          const result = new Function('doc', `"use strict"; return (${rest.join(' ')});`)(state.doc);
          log('info', 'console', typeof result === 'object' ? JSON.stringify(result).slice(0, 400) : String(result));
          break;
        }
        default:
          throw new Error(`Unknown command "${cmd}". Type "help".`);
      }
    } catch (err) {
      log('error', 'console', err instanceof Error ? err.message : String(err));
    }
    setCommand('');
  };

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="row gap-4" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
        {(['log', 'info', 'warn', 'error'] as ConsoleLevel[]).map((lvl) => (
          <button
            key={lvl}
            className={`btn xs ${levels[lvl] ? 'active' : ''}`}
            onClick={() => setLevels((s) => ({ ...s, [lvl]: !s[lvl] }))}
            aria-pressed={levels[lvl]}
          >
            {lvl}
            <span className="dim">{consoleEntries.filter((e) => e.level === lvl).length}</span>
          </button>
        ))}
        <div className="grow" />
        <input
          className="input"
          style={{ width: 160, height: 22 }}
          placeholder="Filter output…"
          aria-label="Filter console"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="icon-btn" title="Clear console" aria-label="Clear console" onClick={clearConsole}>
          <Icon.Trash size={12} />
        </button>
      </div>
      <div className="panel-body console-list" id="nexo-console-log" role="log" aria-live="polite" aria-label="Console output" style={{ overflowY: 'auto' }}>
        {filtered.length === 0 && <div className="empty-state" style={{ padding: 18 }}>No console output yet.</div>}
        {filtered.map((entry) => (
          <div key={entry.id} className={`console-row ${entry.level}`}>
            <span className="lvl">{entry.level}</span>
            <span className="src">{entry.source}</span>
            <span className="msg" style={{ whiteSpace: 'pre-wrap' }}>{entry.message}</span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      <div className="row gap-4" style={{ padding: '4px 8px', borderTop: '1px solid var(--line)', background: 'var(--bg-1)' }}>
        <span className="mono dim">{'>'}</span>
        <input
          className="input mono"
          style={{ height: 22, border: 'none', background: 'transparent' }}
          placeholder="Type a command… (help)"
          aria-label="Console command"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') runCommand();
            if (e.key === 'ArrowUp') { /* history hooks in later phase */ }
          }}
        />
        <button className="btn xs" onClick={runCommand}>Run</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Asset browser
// ---------------------------------------------------------------------------

function kindIcon(kind: AssetRecord['kind']) {
  switch (kind) {
    case 'texture': case 'hdr': return <Icon.Image size={14} />;
    case 'audio': return <Icon.Music size={14} />;
    case 'model': return <Icon.Model size={14} />;
    case 'script': return <Icon.Code size={14} />;
    case 'shader': return <Icon.Palette size={14} />;
    default: return <Icon.File size={14} />;
  }
}

const ACCEPTED = '.png,.jpg,.jpeg,.webp,.ktx2,.hdr,.glb,.gltf,.obj,.wav,.mp3,.ogg';

export function AssetPanel() {
  const doc = useEditor((s) => s.doc);
  const addAsset = useEditor((s) => s.addAsset);
  const removeAsset = useEditor((s) => s.removeAsset);
  const assetSelection = useEditor((s) => s.assetSelection);
  const setAssetSelection = useEditor((s) => s.setAssetSelection);
  const log = useEditor((s) => s.log);
  const toast = useEditor((s) => s.setToast);
  const { engine } = useEngine();
  const [filter, setFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | AssetRecord['kind']>('all');
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const assets = useMemo(
    () =>
      doc.assets
        .filter((a) => (kindFilter === 'all' || a.kind === kindFilter) && a.name.toLowerCase().includes(filter.toLowerCase()))
        .sort((a, b) => b.createdAt - a.createdAt),
    [doc.assets, filter, kindFilter],
  );

  const inferKind = (name: string, mime: string): AssetRecord['kind'] => {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (['png', 'jpg', 'jpeg', 'webp', 'ktx2'].includes(ext)) return 'texture';
    if (ext === 'hdr') return 'hdr';
    if (['glb', 'gltf', 'obj', 'fbx'].includes(ext)) return 'model';
    if (['wav', 'mp3', 'ogg'].includes(ext)) return 'audio';
    if (mime.startsWith('image/')) return 'texture';
    if (mime.startsWith('audio/')) return 'audio';
    return 'data';
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    for (const file of Array.from(files)) {
      try {
        const kind = inferKind(file.name, file.type);
        const upload = await cloud.uploadAsset(file);
        const record: AssetRecord = {
          id: `ast_${Math.random().toString(36).slice(2, 10)}`,
          name: file.name,
          kind,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          url: upload?.publicUrl,
          createdAt: Date.now(),
          tags: [],
          lastUsed: Date.now(),
        };
        addAsset(record);
        log('info', 'assets', `Imported ${file.name} (${formatBytes(file.size)})`);

        // Models are additionally imported into the scene as geometry.
        if (kind === 'model' && engine) {
          const result = await engine.importModel(file);
          if (result) {
            log('info', 'assets', `Parsed ${result.meshes.length} mesh(es) from ${file.name}`);
            toast(`Imported ${file.name}`, 'success');
          }
        }
      } catch (err) {
        log('error', 'assets', `Failed to import ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setUploading(false);
  };

  return (
    <div
      className="col"
      style={{ height: '100%', minHeight: 0 }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void onFiles(e.dataTransfer.files);
      }}
    >
      <div className="row gap-4" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
        <div className="row gap-4 grow" style={{ background: 'var(--bg-1)', border: '1px solid var(--line)', borderRadius: 4, padding: '0 6px', height: 22, maxWidth: 230 }}>
          <Icon.Search size={11} style={{ color: 'var(--text-4)' }} />
          <input
            className="input" style={{ border: 'none', background: 'transparent', padding: 0, height: 20 }}
            placeholder="Search assets…" aria-label="Search assets" value={filter} onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <select className="select" style={{ width: 104, height: 22 }} value={kindFilter} aria-label="Filter by type" onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}>
          <option value="all">All types</option>
          <option value="model">Models</option>
          <option value="texture">Textures</option>
          <option value="hdr">HDR</option>
          <option value="audio">Audio</option>
          <option value="data">Data</option>
        </select>
        <div className="grow" />
        <span className="dim" style={{ fontSize: 10 }}>
          {doc.assets.length} items · {formatBytes(doc.assets.reduce((s, a) => s + a.size, 0))}
        </span>
        <button className="btn sm" onClick={() => inputRef.current?.click()} disabled={uploading}>
          {uploading ? <span className="spinner" /> : <Icon.Upload size={12} />} Import
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPTED}
          style={{ display: 'none' }}
          aria-label="Import asset files"
          onChange={(e) => void onFiles(e.target.files)}
        />
      </div>

      {assets.length === 0 ? (
        <EmptyState
          icon={<Icon.Folder size={22} />}
          title="No assets yet"
          hint="Drop files here or use Import. Supported: PNG, JPEG, WebP, KTX2, HDR, GLB, GLTF, OBJ, FBX, WAV, MP3."
        />
      ) : (
        <div className="panel-body" style={{ padding: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 8 }}>
            {assets.map((asset) => (
              <div
                key={asset.id}
                className={`card clickable ${assetSelection === asset.id ? 'active' : ''}`}
                style={{ borderColor: assetSelection === asset.id ? 'var(--accent)' : undefined }}
                onClick={() => setAssetSelection(asset.id)}
                data-asset-id={asset.id}
              >
                <div style={{ height: 62, display: 'grid', placeItems: 'center', background: 'var(--bg-1)', borderBottom: '1px solid var(--line)', overflow: 'hidden' }}>
                  {asset.kind === 'texture' && asset.url ? (
                    <img src={asset.url} alt={asset.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <span style={{ color: 'var(--text-4)' }}>{kindIcon(asset.kind)}</span>
                  )}
                </div>
                <div style={{ padding: '5px 7px' }}>
                  <div className="truncate" style={{ fontSize: 11, fontWeight: 550 }} title={asset.name}>{asset.name}</div>
                  <div className="row-between" style={{ marginTop: 2 }}>
                    <span className="dim" style={{ fontSize: 9.5 }}>{asset.kind} · {formatBytes(asset.size)}</span>
                    <button
                      className="icon-btn" style={{ width: 16, height: 16 }}
                      title="Remove asset" aria-label={`Remove ${asset.name}`}
                      onClick={(e) => { e.stopPropagation(); removeAsset(asset.id); }}
                    >
                      <Icon.Trash size={10} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Timeline / animation
// ---------------------------------------------------------------------------

export function TimelinePanel() {
  const doc = useEditor((s) => s.doc);
  const playhead = useEditor((s) => s.timelinePlayhead);
  const setPlayhead = useEditor((s) => s.setTimelinePlayhead);
  const playing = useEditor((s) => s.timelinePlaying);
  const setPlaying = useEditor((s) => s.setTimelinePlaying);
  const activeAnimation = useEditor((s) => s.activeAnimation);
  const setActiveAnimation = useEditor((s) => s.setActiveAnimation);
  const addAnimationClip = useEditor((s) => s.addAnimationClip);
  const updateAnimation = useEditor((s) => s.updateAnimation);
  const primaryId = useEditor((s) => s.primaryId);

  const clip = doc.animations.find((c) => c.id === activeAnimation) ?? doc.animations[0] ?? null;

  useEffect(() => {
    if (!playing || !clip) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = (useEditor.getState().timelinePlayhead + dt) % clip.duration;
      setPlayhead(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, clip, setPlayhead]);

  const addTrack = () => {
    if (!clip || !primaryId) return;
    updateAnimation(clip.id, (c) => {
      const entity = doc.entities.find((e) => e.id === primaryId);
      // Brand palette only: warm gold / ember / ivory, cycled per track.
      const palette = ['#d8b46a', '#e0813f', '#e9e2d0', '#b06a4a'];
      c.tracks.push({
        id: `trk_${Math.random().toString(36).slice(2, 8)}`,
        entityId: primaryId,
        property: 'position.y',
        keyframes: [{ id: `k_${Math.random().toString(36).slice(2, 8)}`, time: 0, value: entity?.transform.position[1] ?? 0, easing: 'linear' }],
        color: palette[c.tracks.length % palette.length],
      });
    });
  };

  if (!clip) {
    return (
      <EmptyState
        icon={<Icon.Clock size={22} />}
        title="No animation clips"
        hint="Create a clip to keyframe object properties over time."
        action={<button className="btn sm" onClick={() => addAnimationClip()}><Icon.Plus size={11} /> New clip</button>}
      />
    );
  }

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="row gap-4" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
        <select
          className="select" style={{ width: 136, height: 22 }}
          value={clip.id} aria-label="Active animation clip"
          onChange={(e) => setActiveAnimation(e.target.value)}
        >
          {doc.animations.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button className="icon-btn" title={playing ? 'Pause' : 'Play'} aria-label="Play animation" onClick={() => setPlaying(!playing)}>
          {playing ? <Icon.Pause size={12} /> : <Icon.Play size={12} />}
        </button>
        <button className="icon-btn" title="Stop" aria-label="Stop animation" onClick={() => { setPlaying(false); setPlayhead(0); }}>
          <Icon.Stop size={12} />
        </button>
        <span className="mono dim">{playhead.toFixed(2)}s / {clip.duration}s</span>
        <div style={{ flex: 1 }} />
        <NumberField value={clip.duration} min={0.2} max={120} step={0.1} onChange={(v) => updateAnimation(clip.id, (c) => { c.duration = v; })} title="Clip duration" />
        <button className="btn xs" onClick={addTrack} disabled={!primaryId} title="Key the selected object">+ Track</button>
        <button className="btn xs" onClick={() => addAnimationClip()}><Icon.Plus size={10} /> Clip</button>
      </div>
      <div className="panel-body" style={{ padding: '6px 8px' }}>
        <div style={{ position: 'relative', height: 22, borderBottom: '1px solid var(--line)', marginBottom: 6 }}>
          {Array.from({ length: Math.floor(clip.duration) + 1 }, (_, i) => (
            <span key={i} className="mono dim" style={{ position: 'absolute', left: `${(i / clip.duration) * 100}%`, fontSize: 9 }}>
              {i}s
            </span>
          ))}
          <div style={{ position: 'absolute', left: `${(playhead / clip.duration) * 100}%`, top: 0, bottom: -6, width: 1, background: 'var(--danger)' }} />
        </div>
        <input
          type="range" min={0} max={clip.duration} step={0.01} value={playhead}
          aria-label="Timeline playhead" onChange={(e) => setPlayhead(Number(e.target.value))}
          style={{ marginBottom: 8 }}
        />
        {clip.tracks.length === 0 ? (
          <p className="dim" style={{ fontSize: 11, margin: 0 }}>
            No tracks. Select an object in the scene, then press “+ Track” to key its transform.
          </p>
        ) : (
          clip.tracks.map((track) => {
            const entity = doc.entities.find((e) => e.id === track.entityId);
            return (
              <div key={track.id} className="row gap-6" style={{ height: 30, borderBottom: '1px solid var(--line-soft)' }}>
                <span className="truncate" style={{ width: 150, fontSize: 11 }}>{entity?.name ?? 'missing'} · {track.property}</span>
                <div style={{ position: 'relative', flex: 1, height: 18, background: 'var(--bg-1)', borderRadius: 3 }}>
                  {track.keyframes.map((k) => (
                    <span
                      key={k.id}
                      title={`${k.time.toFixed(2)}s → ${k.value.toFixed(2)}`}
                      style={{
                        position: 'absolute', left: `${(k.time / clip.duration) * 100}%`, top: 4,
                        width: 9, height: 9, transform: 'rotate(45deg)', background: track.color,
                        border: '1px solid #0b0d11', borderRadius: 1,
                      }}
                    />
                  ))}
                </div>
                <button
                  className="icon-btn" style={{ width: 18, height: 18 }} title="Add keyframe at playhead"
                  onClick={() => updateAnimation(clip.id, (c) => {
                    const t = c.tracks.find((x) => x.id === track.id);
                    t?.keyframes.push({ id: `k_${Math.random().toString(36).slice(2, 8)}`, time: playhead, value: entity?.transform.position[1] ?? 0, easing: 'linear' });
                  })}
                >
                  <Icon.Plus size={10} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export function AnimationPanel() {
  const doc = useEditor((s) => s.doc);
  const addAnimationClip = useEditor((s) => s.addAnimationClip);
  const setActiveAnimation = useEditor((s) => s.setActiveAnimation);
  const updateAnimation = useEditor((s) => s.updateAnimation);
  const bottomTab = useEditor((s) => s.bottomTab);

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="row gap-4" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
        <span className="panel-title">Animation clips</span>
        <div style={{ flex: 1 }} />
        <button className="btn xs" onClick={() => addAnimationClip()}><Icon.Plus size={10} /> New clip</button>
        <button className="btn xs" onClick={() => useEditor.getState().setBottomTab('timeline')}>Open timeline</button>
      </div>
      <div className="panel-body">
        {doc.animations.length === 0 && (
          <EmptyState icon={<Icon.Clock size={20} />} title="No clips" hint="Animation clips hold keyframed tracks for any object property." />
        )}
        {doc.animations.map((clip) => (
          <div key={clip.id} className="list-item" onClick={() => { setActiveAnimation(clip.id); useEditor.getState().setBottomTab('timeline'); }}>
            <Icon.Clock size={14} />
            <span className="grow truncate">{clip.name}</span>
            <span className="dim mono">{clip.duration}s</span>
            <span className="chip">{clip.tracks.length} tracks</span>
            <label className="checkbox" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={clip.loop} onChange={(e) => updateAnimation(clip.id, (c) => { c.loop = e.target.checked; })} />
              <span>loop</span>
            </label>
            {bottomTab === 'animation' && <Icon.ChevronRight size={12} />}
          </div>
        ))}
        <div style={{ padding: 10 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Skeletal animation & IK</div>
          <p className="dim" style={{ margin: 0, fontSize: 11, lineHeight: 1.6 }}>
            Import a rigged GLB to get an articulated skeleton. Playback, blending between clips and
            two-bone IK targets are wired through the Babylon skeleton API; clips authored here drive
            transform tracks for non-skinned objects.
          </p>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Profiler
// ---------------------------------------------------------------------------

export function ProfilerPanel() {
  const perf = useEditor((s) => s.perf);
  const history = useEditor((s) => s.perfHistory);
  const doc = useEditor((s) => s.doc);
  const updateRenderer = useEditor((s) => s.updateRenderer);
  const { engine } = useEngine();

  const mem = typeof performance !== 'undefined' ? (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory : undefined;

  const metrics = [
    { k: 'FPS', v: perf ? perf.fps.toFixed(0) : '—', u: '' },
    { k: 'Frame', v: perf ? perf.frameMs.toFixed(1) : '—', u: 'ms' },
    { k: 'Draw calls', v: perf ? String(perf.drawCalls) : '—', u: '' },
    { k: 'Triangles', v: perf ? (perf.triangles > 1000 ? `${(perf.triangles / 1000).toFixed(1)}k` : String(Math.round(perf.triangles))) : '—', u: '' },
    { k: 'Active meshes', v: perf ? String(perf.activeMeshes) : '—', u: '' },
    { k: 'Instances', v: perf ? String(perf.instances) : '—', u: '' },
    { k: 'Textures', v: perf ? String(perf.textures) : '—', u: '' },
    { k: 'Geometries', v: perf ? String(perf.geometries) : '—', u: '' },
    { k: 'JS heap', v: perf && perf.heapMB ? perf.heapMB.toFixed(0) : mem ? (mem.usedJSHeapSize / 1048576).toFixed(0) : 'n/a', u: 'MB' },
    { k: 'Resolution', v: perf ? `${Math.round(perf.resolutionScale * 100)}` : '—', u: '%' },
  ];

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="row gap-6" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
        <span className="panel-title">Profiler</span>
        <div style={{ flex: 1 }} />
        <span className="chip">{doc.renderer.quality.toUpperCase()}</span>
        <select className="select" style={{ width: 96, height: 22 }} value={doc.renderer.quality} aria-label="Quality preset" onChange={(e) => updateRenderer({ quality: e.target.value as never })}>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="ultra">Ultra</option>
        </select>
        <label className="checkbox">
          <input type="checkbox" checked={doc.renderer.dynamicResolution} onChange={(e) => updateRenderer({ dynamicResolution: e.target.checked })} />
          <span>Adaptive</span>
        </label>
        <button className="btn xs" onClick={() => engine?.applyQuality(doc.renderer.quality, 'manual')}>Re-apply</button>
      </div>
      <div className="panel-body">
        <div className="profiler-grid">
          {metrics.map((m) => (
            <div className="metric" key={m.k}>
              <span className="k">{m.k}</span>
              <span className="v">{m.v}<span className="u">{m.u}</span></span>
            </div>
          ))}
        </div>
        <div style={{ padding: '8px 10px' }}>
          <div className="row-between" style={{ marginBottom: 4 }}>
            <span className="panel-title">Frame time (last 120 samples)</span>
            <span className="dim mono">{history.length ? `${(history.reduce((s, h) => s + h.frameMs, 0) / history.length).toFixed(1)} ms avg` : '—'}</span>
          </div>
          <div className="card" style={{ padding: 6, background: 'var(--bg-1)' }}>
            <Sparkline values={history.map((h) => h.frameMs)} max={50} color="var(--accent)" height={54} />
          </div>
          <div className="row gap-8" style={{ marginTop: 8, flexWrap: 'wrap' }}>
            <span className="chip">GPU time: not exposed by this browser</span>
            <span className="chip">Target {doc.renderer.targetFps} FPS</span>
            <span className="chip">LOD bias {doc.renderer.lodBias.toFixed(2)}</span>
            <span className="chip">{doc.renderer.occlusionCulling ? 'Occlusion culling on' : 'Occlusion culling off'}</span>
            <span className="chip">{doc.renderer.frustumCulling ? 'Frustum culling on' : 'Frustum culling off'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Debugger
// ---------------------------------------------------------------------------

export function DebugPanel() {
  const perf = useEditor((s) => s.perf);
  const doc = useEditor((s) => s.doc);
  const featureStatus = useEditor((s) => s.featureStatus);
  const { engine, bootInfo } = useEngine();
  const physics = engine?.physics.getStatus();
  const stats = bootInfo?.capabilities;

  return (
    <div className="panel-body" style={{ padding: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(258px, 1fr))', gap: 10 }}>
        <div className="card" style={{ padding: 10 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Runtime</div>
          {[
            ['Backend', bootInfo?.backend?.toUpperCase() ?? '—'],
            ['GPU', stats?.gpu.renderer ?? '—'],
            ['GPU tier', stats?.gpu.tier ?? '—'],
            ['WebGPU', stats?.webgpu ? 'available' : 'unavailable'],
            ['WebGL2', stats?.webgl2 ? 'available' : 'unavailable'],
            ['WASM SIMD', stats?.simd ? 'supported' : 'not supported'],
            ['Cores', String(stats?.hardwareConcurrency ?? '—')],
            ['Device memory', stats ? `${stats.deviceMemoryGB} GB` : '—'],
            ['Physics', physics ? `${physics.status} · ${physics.bodyCount} bodies` : 'not started'],
          ].map(([k, v]) => (
            <div className="row-between" key={k} style={{ padding: '2px 0' }}>
              <span className="dim" style={{ fontSize: 11 }}>{k}</span>
              <span className="mono" style={{ fontSize: 10.5 }}>{v}</span>
            </div>
          ))}
        </div>

        <div className="card" style={{ padding: 10 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Feature status</div>
          {featureStatus.slice(0, 12).map((f) => (
            <div className="row-between" key={f.key} style={{ padding: '2px 0' }}>
              <span className="row gap-4" style={{ fontSize: 11 }}>
                <span className={`dot ${f.active ? 'ok' : 'idle'}`} />
                {f.label}
                {f.experimental && <span className="chip warn" style={{ height: 14, fontSize: 8.5 }}>exp</span>}
              </span>
              <span className="dim mono" style={{ fontSize: 10 }}>{f.note}</span>
            </div>
          ))}
        </div>

        <div className="card" style={{ padding: 10 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Scene document</div>
          {[
            ['Entities', String(doc.entities.length)],
            ['Materials', String(doc.materials.length)],
            ['Assets', String(doc.assets.length)],
            ['Scripts', String(doc.entities.reduce((s, e) => s + e.scripts.length, 0))],
            ['Animations', String(doc.animations.length)],
            ['Shader graphs', String(doc.shaderGraphs.length)],
            ['Doc size', formatBytes(new Blob([JSON.stringify(doc)]).size)],
            ['Schema', `v${doc.schema}`],
            ['Updated', relativeTime(doc.updatedAt)],
          ].map(([k, v]) => (
            <div className="row-between" key={k} style={{ padding: '2px 0' }}>
              <span className="dim" style={{ fontSize: 11 }}>{k}</span>
              <span className="mono" style={{ fontSize: 10.5 }}>{v}</span>
            </div>
          ))}
        </div>

        <div className="card" style={{ padding: 10 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Memory &amp; culling</div>
          {[
            ['Draw calls', perf ? String(perf.drawCalls) : '—'],
            ['Active / total meshes', perf ? `${perf.activeMeshes} / ${doc.entities.length}` : '—'],
            ['Textures', perf ? String(perf.textures) : '—'],
            ['Geometries', perf ? String(perf.geometries) : '—'],
            ['Resolution scale', perf ? `${Math.round(perf.resolutionScale * 100)}%` : '—'],
            ['JS heap', perf && perf.heapMB ? `${perf.heapMB} MB` : 'unavailable'],
          ].map(([k, v]) => (
            <div className="row-between" key={k} style={{ padding: '2px 0' }}>
              <span className="dim" style={{ fontSize: 11 }}>{k}</span>
              <span className="mono" style={{ fontSize: 10.5 }}>{v}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Builds
// ---------------------------------------------------------------------------

export function BuildsPanel() {
  const jobs = useEditor((s) => s.buildJobs);
  const updateBuildJob = useEditor((s) => s.updateBuildJob);
  const setBuildJobs = useEditor((s) => s.setBuildJobs);
  const doc = useEditor((s) => s.doc);
  const log = useEditor((s) => s.log);

  useEffect(() => {
    void cloud.listBuilds().then((j) => { if (j.length) setBuildJobs(j); });
  }, [setBuildJobs]);

  const queue = async (target: 'html5' | 'windows' | 'android') => {
    // `queueBuildFor` is the local-first wrapper: it queues against the remote
    // build service when one is configured and otherwise runs the in-browser
    // pipeline. Going straight to the transport used to return null locally, so
    // the button appeared to do nothing.
    const job = await cloud.queueBuildFor(doc, target);
    updateBuildJob(job);
    log(job.status === 'unsupported' ? 'warn' : 'info', 'build', `Queued ${target} build (${job.id})`);
  };

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="row gap-4" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
        <span className="panel-title">Build jobs</span>
        <div style={{ flex: 1 }} />
        <button className="btn xs" onClick={() => queue('html5')}>Queue HTML5</button>
        <button className="btn xs" onClick={() => queue('windows')} title="Requires the cloud build service">Windows</button>
        <button className="btn xs" onClick={() => queue('android')} title="Requires the cloud build service">Android</button>
      </div>
      <div className="panel-body">
        {jobs.length === 0 && (
          <EmptyState
            icon={<Icon.Build size={20} />}
            title="No build jobs"
            hint="Queue an HTML5 build to run through the background pipeline. Native targets require the cloud build service."
          />
        )}
        {jobs.map((job) => (
          <div key={job.id} className="list-item" style={{ alignItems: 'flex-start' }}>
            <span className={`dot ${job.status === 'succeeded' ? 'ok' : job.status === 'failed' || job.status === 'unsupported' ? 'danger' : 'warn'}`} style={{ marginTop: 4 }} />
            <div className="grow">
              <div className="row gap-6">
                <span style={{ fontWeight: 600 }}>{job.target}</span>
                <span className="chip">{job.status}</span>
                {job.artifactUrl && (
                  <button
                    className="btn xs"
                    onClick={async () => {
                      // Local builds have no HTTP artifact endpoint: regenerate
                      // the zip from the current document instead.
                      const local = job.artifactUrl!.startsWith('nexo-build://');
                      const blob = local
                        ? await cloud.downloadArtifact(job, doc)
                        : await fetch(job.artifactUrl!).then((r) => r.blob());
                      if (blob) downloadBlob(blob, job.artifactName ?? 'build.zip');
                    }}
                  >
                    <Icon.Download size={10} /> Download
                  </button>
                )}
              </div>
              <div className="dim" style={{ fontSize: 10.5, marginTop: 2 }}>{job.message}</div>
              <pre className="mono dim" style={{ margin: '4px 0 0', fontSize: 10, whiteSpace: 'pre-wrap', maxHeight: 76, overflow: 'auto' }}>
                {job.log.join('\n')}
              </pre>
            </div>
            <span className="dim mono" style={{ fontSize: 10 }}>{relativeTime(job.createdAt)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
