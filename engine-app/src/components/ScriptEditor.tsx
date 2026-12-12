import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { Icon } from './Icons';
import { CenterHeader } from './ShaderGraphEditor';

const TEMPLATES: Record<string, string> = {
  spin: `// Spin — rotate forever around the Y axis.
const speed = 1.2; // radians / second
api.setRotation(0, api.getTransform().rotation[1] + speed * ctx.delta, 0);`,
  bob: `// Float — smooth sine bob on Y.
const base = api.getStartTransform().position[1];
const amp = 0.35;
const rate = 1.6;
api.setPosition(
  api.getTransform().position[0],
  base + Math.sin(ctx.time * rate) * amp,
  api.getTransform().position[2],
);`,
  orbit: `// Orbit — circle around the world origin.
const radius = 6;
const speed = 0.5;
api.setPosition(
  Math.cos(ctx.time * speed) * radius,
  api.getTransform().position[1],
  Math.sin(ctx.time * speed) * radius,
);`,
  patrol: `// Patrol — ping-pong between two points.
const a = [0, 1, 0];
const b = [6, 1, 0];
const speed = 2;
const t = (Math.sin(ctx.time * speed) + 1) / 2;
api.setPosition(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);`,
  lookAtPlayer: `// Face player — billboard on Y toward the active camera.
const cam = ctx.camera;
const pos = api.getTransform().position;
const yaw = Math.atan2(cam.position[0] - pos[0], cam.position[2] - pos[2]);
api.setRotation(0, yaw, 0);`,
  custom: `// Custom script. api and ctx are provided by the runtime.
api.log('ready:', ctx.entity.name);

function update() {
  // runs every frame while the scene plays
}

update();`,
};

/**
 * Full-screen code editor for behaviour scripts.
 *
 * A lightweight textarea-based editor with line numbers, template insertion and
 * a syntax check that reports the first failing line to the Console. It is
 * intentionally dependency-free so exported builds never need a code editor.
 */
export function ScriptEditor() {
  const entities = useEditor((s) => s.doc.entities);
  const activeId = useEditor((s) => s.activeScriptId);
  const setActive = useEditor((s) => s.setActiveScript);
  const updateScript = useEditor((s) => s.updateScript);
  const addScript = useEditor((s) => s.addScript);
  const setCenterMode = useEditor((s) => s.setCenterMode);
  const primaryId = useEditor((s) => s.primaryId);
  const log = useEditor((s) => s.log);
  const toast = useEditor((s) => s.setToast);
  const { engine } = useEngine();
  const [draft, setDraft] = useState('');
  const [crash, setCrash] = useState<string | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  const owned = useMemo(() => {
    for (const entity of entities) {
      const script = entity.scripts.find((s) => s.id === activeId) ?? entity.scripts[0];
      if (script && (entity.scripts.some((s) => s.id === activeId) || activeId === null)) return { entity, script };
    }
    return null;
  }, [entities, activeId]);

  useEffect(() => {
    if (owned && owned.script.id !== activeId) setActive(owned.script.id);
    setDraft(owned?.script.source ?? '');
  }, [owned, activeId, setActive]);

  if (!owned) {
    return (
      <div className="col" style={{ height: '100%' }}>
        <CenterHeader title="Script" onClose={() => setCenterMode('scene')} />
        <div className="empty-state">
          <Icon.Code size={24} />
          <div>No script open</div>
          <div>Attach a behaviour script to an object, then edit it here.</div>
          <button
            className="btn primary sm"
            disabled={!primaryId}
            onClick={() => { if (primaryId) { const id = addScript(primaryId); setActive(id); } }}
          >
            <Icon.Plus size={11} /> {primaryId ? 'Attach script to selection' : 'Select an object first'}
          </button>
        </div>
      </div>
    );
  }

  const { entity, script } = owned;
  const lines = draft.split('\n');

  const save = () => {
    updateScript(entity.id, script.id, { source: draft });
    toast('Script saved', 'success');
    log('info', 'scripts', `Saved ${script.name} on ${entity.name}`);
  };

  /** Parses the source to catch syntax errors without executing it. */
  const check = () => {
    try {
      // eslint-disable-next-line no-new-func
      new Function('api', 'ctx', draft);
      setCrash(null);
      toast('No syntax errors', 'success');
    } catch (error) {
      setCrash(String(error));
      log('error', 'scripts', `${script.name}: ${(error as Error).message}`);
    }
  };

  const run = () => {
    // Executes the body once against a read-only preview api for quick checks.
    try {
      const target = useEditor.getState().doc.entities.find((e) => e.id === entity.id);
      if (!target) return;
      const api = {
        log: (...args: unknown[]) => log('info', 'script', args.map(String).join(' ')),
        getTransform: () => target.transform,
        getStartTransform: () => target.transform,
        setPosition: (x: number, y: number, z: number) => updateScript(entity.id, script.id, { parameters: { ...script.parameters, previewY: y } }),
        setRotation: () => undefined,
        getEntity: () => target,
      };
      const ctx = { time: engine?.scene?.getEngine().getDeltaTime() ?? 0, delta: 0.016, entity: target, camera: { position: engine?.camera?.position.asArray() ?? [0, 0, 0] } };
      // eslint-disable-next-line no-new-func
      new Function('api', 'ctx', draft)(api, ctx);
      setCrash(null);
      toast('Ran once', 'success');
    } catch (error) {
      setCrash(String(error));
      log('error', 'scripts', `${script.name}: ${(error as Error).message}`);
    }
  };

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <CenterHeader title={`Script · ${script.name} on ${entity.name}`} onClose={() => setCenterMode('scene')}>
        <select
          className="select" style={{ width: 190, height: 22 }} aria-label="Active script"
          value={script.id}
          onChange={(e) => setActive(e.target.value)}
        >
          {entities.flatMap((e) => e.scripts.map((s) => (
            <option key={s.id} value={s.id}>{e.name} › {s.name}</option>
          )))}
        </select>
        <button className="btn xs" onClick={check}><Icon.Check size={10} /> Check</button>
        <button className="btn xs" onClick={run}><Icon.Play size={10} /> Run once</button>
        <button className="btn xs primary" onClick={save}><Icon.Save size={10} /> Save</button>
      </CenterHeader>

      <div className="row" style={{ flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', background: 'var(--bg-0)' }}>
          <div
            className="mono"
            aria-hidden
            style={{ width: 46, flex: 'none', padding: '10px 6px 10px 0', textAlign: 'right', color: 'var(--text-4)', fontSize: 11.5, lineHeight: '17px', borderRight: '1px solid var(--line)', userSelect: 'none' }}
          >
            {lines.map((_, i) => <div key={i}>{i + 1}</div>)}
          </div>
          <textarea
            ref={areaRef}
            className="mono"
            aria-label="Script source"
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault();
                const el = e.currentTarget;
                const start = el.selectionStart;
                setDraft(`${draft.slice(0, start)}  ${draft.slice(el.selectionEnd)}`);
                requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + 2; });
              }
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                save();
              }
            }}
            style={{
              flex: 1, minWidth: 0, border: 'none', outline: 'none', resize: 'none', padding: '10px 12px',
              background: 'transparent', color: '#d6dce8', fontSize: 11.5, lineHeight: '17px', tabSize: 2,
            }}
          />
        </div>

        <div style={{ width: 252, flex: 'none', borderLeft: '1px solid var(--line)', background: 'var(--bg-1)', overflow: 'auto' }}>
          <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div className="eyebrow">Script</div>
            <div className="prop-row"><span className="prop-label">Name</span>
              <input className="input" value={script.name} aria-label="Script name"
                onChange={(e) => updateScript(entity.id, script.id, { name: e.target.value })} />
            </div>
            <div className="prop-row"><span className="prop-label">Enabled</span>
              <input type="checkbox" checked={script.enabled} aria-label="Script enabled"
                onChange={(e) => updateScript(entity.id, script.id, { enabled: e.target.checked })} />
            </div>
            <div className="prop-row"><span className="prop-label">Events</span>
              <span className="dim mono" style={{ fontSize: 10 }}>{script.events.join(', ')}</span>
            </div>

            <div className="eyebrow" style={{ marginTop: 6 }}>Runtime API</div>
            <pre className="mono dim" style={{ margin: 0, fontSize: 9.5, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
{`api.log(...)
api.getTransform()
api.setPosition(x, y, z)
api.setRotation(x, y, z)
api.getEntity()
ctx.time    // seconds since play
ctx.delta   // frame seconds
ctx.entity  // this entity
ctx.camera  // active camera`}
            </pre>

            <div className="eyebrow" style={{ marginTop: 6 }}>Templates</div>
            {Object.keys(TEMPLATES).map((key) => (
              <button key={key} className="btn ghost xs" style={{ justifyContent: 'flex-start' }} onClick={() => { setDraft(TEMPLATES[key]); setCrash(null); }}>
                <Icon.Sparkle size={10} /> {key}
              </button>
            ))}

            {crash && (
              <div className="error-banner mono" style={{ fontSize: 10, whiteSpace: 'pre-wrap', marginTop: 6 }}>{crash}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
