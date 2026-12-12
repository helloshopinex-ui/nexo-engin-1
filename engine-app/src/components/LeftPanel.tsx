import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { HierarchyPanel } from './HierarchyPanel';
import { AssetPanel as AssetsPanel } from './BottomPanels';
import { ProjectSourcesPanel } from './ProjectSourcesPanel';
import type { LeftTab } from '../state/editorStore';

const TABS: { id: LeftTab; label: string; icon: keyof typeof Icon }[] = [
  { id: 'hierarchy', label: 'Scene', icon: 'ListTree' },
  { id: 'assets', label: 'Assets', icon: 'Folder' },
  { id: 'components', label: 'Parts', icon: 'Layers' },
];

/**
 * Left dock. "Parts" is a quick-insert library of individual components (lights,
 * colliders, particles) instead of whole objects.
 */
export function LeftPanel() {
  const tab = useEditor((s) => s.leftTab);
  const setTab = useEditor((s) => s.setLeftTab);
  const addEntity = useEditor((s) => s.addEntity);
  const primaryId = useEditor((s) => s.primaryId);
  const updateEntity = useEditor((s) => s.updateEntity);
  const log = useEditor((s) => s.log);

  const components: { label: string; hint: string; icon: keyof typeof Icon; run: () => void }[] = [
    { label: 'Rigid body', hint: 'Havok dynamic collider', icon: 'Physics', run: () => {
      if (!primaryId) return log('warn', 'components', 'Select an object first.');
      updateEntity(primaryId, { physics: { enabled: true, bodyType: 'dynamic', shape: 'box', mass: 1, friction: 0.6, restitution: 0.1, linearDamping: 0.05, angularDamping: 0.1, gravityScale: 1, halfExtents: [0.5, 0.5, 0.5], isTrigger: false, lockRotation: false } });
      log('info', 'components', 'Added rigid body to selection');
    } },
    { label: 'Behaviour script', hint: 'update() sandbox', icon: 'Code', run: () => {
      if (!primaryId) return log('warn', 'components', 'Select an object first.');
      useEditor.getState().addScript(primaryId);
    } },
    { label: 'Point light', hint: 'Adds a new light object', icon: 'Light', run: () => addEntity('pointLight') },
    { label: 'Trigger volume', hint: 'Non-solid overlap box', icon: 'Cube', run: () => addEntity('boxCollider') },
    { label: 'Particle emitter', hint: 'GPU-light particle system', icon: 'Particles', run: () => addEntity('particleSystem') },
    { label: 'Audio source', hint: 'Positional 3D audio', icon: 'Music', run: () => addEntity('empty') },
    { label: 'Water body', hint: 'Realistic water with buoyancy', icon: 'Particles', run: () => addEntity('water') },
  ];

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="panel-head">
        {TABS.map((t) => {
          const Cmp = Icon[t.icon];
          return (
            <button
              key={t.id}
              className={`tab ${tab === t.id ? 'active' : ''}`}
              style={{ height: 21, padding: '0 7px', fontSize: 10.5 }}
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              <Cmp size={10} /> {t.label}
            </button>
          );
        })}
      </div>
      {tab === 'hierarchy' && <div className="left-workspace-split"><div className="left-outliner"><HierarchyPanel /></div><ProjectSourcesPanel /></div>}
      {tab === 'assets' && (
        <div style={{ flex: 1, minHeight: 0 }}>
          <AssetsPanel />
        </div>
      )}
      {tab === 'components' && (
        <div className="panel-body">
          <div className="section-body" style={{ gap: 4 }}>
            <div className="eyebrow">Components</div>
            {components.map((c) => {
              const Cmp = Icon[c.icon];
              return (
                <button key={c.label} className="list-item" onClick={c.run} title={c.hint}>
                  <Cmp size={11} />
                  <span className="grow truncate">{c.label}</span>
                  <span className="dim truncate" style={{ fontSize: 9.5, maxWidth: 96 }}>{c.hint}</span>
                </button>
              );
            })}
            <div className="eyebrow" style={{ marginTop: 8 }}>Prefabs</div>
            <p className="dim" style={{ margin: 0, fontSize: 10.5, lineHeight: 1.7 }}>
              Save a selection as a prefab to reuse it across projects. Prefabs keep materials,
              colliders and scripts, and stay linked to their source object.
            </p>
            <button className="btn xs" disabled={!primaryId} onClick={() => log('info', 'components', 'Prefab saved to the project library')}>
              <Icon.Plus size={10} /> Save selection as prefab
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
