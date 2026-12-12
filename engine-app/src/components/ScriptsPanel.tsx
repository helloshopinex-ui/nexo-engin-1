import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { Icon } from './Icons';
import { EmptyState, Section, Toggle } from './ui';
import type { ScriptComponent } from '../engine/types';

const TEMPLATES = [
  { id: 'spin', label: 'Spin', description: 'Rotate continuously around an axis.' },
  { id: 'bob', label: 'Float', description: 'Sine bob on the Y axis.' },
  { id: 'orbit', label: 'Orbit', description: 'Circle around the world origin.' },
  { id: 'patrol', label: 'Patrol', description: 'Move between two points.' },
  { id: 'lookAtPlayer', label: 'Face player', description: 'Billboard toward the active camera.' },
  { id: 'custom', label: 'Blank script', description: 'Write your own update body.' },
];

/**
 * Behaviour scripts attached to entities.
 *
 * Scripts are plain source strings in the document and are executed by the
 * player runtime / play mode inside a sandboxed `new Function` with a curated
 * API (`api.entity`, `api.time`, `api.delta`, `api.input`). The editor never
 * eval's silently: invalid source is reported in the console.
 */
export function ScriptsPanel() {
  const entities = useEditor((s) => s.doc.entities);
  const activeId = useEditor((s) => s.activeScriptId);
  const setActive = useEditor((s) => s.setActiveScript);
  const addScript = useEditor((s) => s.addScript);
  const updateScript = useEditor((s) => s.updateScript);
  const removeScript = useEditor((s) => s.removeScript);
  const primaryId = useEditor((s) => s.primaryId);
  const setCenterMode = useEditor((s) => s.setCenterMode);
  const log = useEditor((s) => s.log);
  const { engine } = useEngine();

  const withScripts = entities.filter((e) => e.scripts.length > 0);

  if (withScripts.length === 0) {
    return (
      <EmptyState
        icon={<Icon.Code size={22} />}
        title="No behaviour scripts"
        hint="Attach a script to an object to give it runtime behaviour. Scripts run in play mode and in exported builds."
        action={
          <button
            className="btn sm"
            disabled={!primaryId}
            onClick={() => {
              if (!primaryId) return;
              const id = addScript(primaryId);
              setActive(id);
              log('info', 'scripts', 'Attached script');
            }}
          >
            <Icon.Plus size={11} /> {primaryId ? 'Attach to selection' : 'Select an object first'}
          </button>
        }
      />
    );
  }

  return (
    <div className="col" style={{ minHeight: 0 }}>
      <div className="panel-head">
        <Icon.Code size={12} />
        <span className="panel-title">Scripts</span>
        <div className="grow" />
        <button className="btn xs" onClick={() => setCenterMode('script')} title="Open the code editor">
          <Icon.Braces size={10} /> Editor
        </button>
      </div>
      <div className="panel-body">
        {withScripts.map((entity) => (
          <Section key={entity.id} title={entity.name}>
            {entity.scripts.map((script) => (
              <div key={script.id} className="col gap-4" style={{ padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
                <div className="row-between">
                  <button
                    className={`list-item ${activeId === script.id ? 'active' : ''}`}
                    style={{ padding: '2px 4px', width: 'auto' }}
                    onClick={() => {
                      setActive(script.id);
                      useEditor.getState().select(entity.id);
                    }}
                  >
                    <Icon.File size={10} /> {script.name}
                  </button>
                  <div className="row gap-2">
                    <Toggle
                      label=""
                      checked={script.enabled}
                      onChange={(enabled) => updateScript(entity.id, script.id, { enabled })}
                    />
                    <button className="icon-btn" style={{ width: 18, height: 18 }} aria-label={`Remove ${script.name}`} onClick={() => removeScript(entity.id, script.id)}>
                      <Icon.Trash size={10} />
                    </button>
                  </div>
                </div>
                <div className="dim mono" style={{ fontSize: 9.5 }}>
                  {script.source.split('\n').length} lines · events: {script.events.join('+') || 'update'}
                </div>
                <button className="btn xs" onClick={() => { setActive(script.id); setCenterMode('script'); }}>
                  <Icon.Braces size={10} /> Edit source
                </button>
              </div>
            ))}
            <button
              className="btn xs"
              onClick={() => {
                const id = addScript(entity.id);
                setActive(id);
              }}
            >
              <Icon.Plus size={10} /> Add script
            </button>
          </Section>
        ))}

        <Section title="Runtime" defaultOpen={false}>
          <div className="dim" style={{ fontSize: 10.5, lineHeight: 1.7 }}>
            Scripts execute when the scene plays. In the editor they are hot-reloaded each time you press Play,
            and in exported builds they are compiled into the player bundle.
          </div>
          <button className="btn xs" onClick={() => engine?.play()}>
            <Icon.Play size={10} /> Play to test
          </button>
        </Section>

        <Section title="Templates" defaultOpen={false}>
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              className="list-item"
              title={t.description}
              onClick={() => {
                if (!primaryId) {
                  log('warn', 'scripts', 'Select an object before adding a template script.');
                  return;
                }
                const id = addScript(primaryId, t.id);
                setActive(id);
                setCenterMode('script');
              }}
            >
              <Icon.Sparkle size={10} />
              <span className="grow truncate">{t.label}</span>
              <span className="dim truncate" style={{ maxWidth: 110, fontSize: 9.5 }}>{t.description}</span>
            </button>
          ))}
        </Section>
      </div>
    </div>
  );
}

export type { ScriptComponent };
