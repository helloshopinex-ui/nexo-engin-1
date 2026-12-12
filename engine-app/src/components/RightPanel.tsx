import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { InspectorPanel } from './InspectorPanel';
import { MaterialEditor } from './MaterialEditor';
import { WorldPanel } from './WorldPanel';
import { PhysicsPanel } from './PhysicsPanel';
import { PhysicsLabPanel } from './PhysicsLabPanel';
import { ScriptsPanel } from './ScriptsPanel';
import { TerrainTools } from './TerrainTools';
import type { RightTab } from '../state/editorStore';

const TABS: { id: RightTab; label: string; icon: keyof typeof Icon; title: string }[] = [
  { id: 'inspector', label: 'Object', icon: 'Sliders', title: 'Inspector' },
  { id: 'material', label: 'Material', icon: 'Palette', title: 'Material editor' },
  { id: 'environment', label: 'World', icon: 'Sun', title: 'World & rendering' },
  { id: 'physics', label: 'Physics', icon: 'Physics', title: 'Physics' },
  { id: 'lab', label: 'Lab', icon: 'Lab', title: 'Physics Lab — validation and live sandbox' },
  { id: 'scripts', label: 'Scripts', icon: 'Code', title: 'Scripts' },
];

/** Right dock: inspector, material, world, physics, scripts, terrain brushes. */
export function RightPanel() {
  const tab = useEditor((s) => s.rightTab);
  const setTab = useEditor((s) => s.setRightTab);
  const tool = useEditor((s) => s.tool);

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="panel-head" style={{ gap: 1, overflowX: 'auto' }}>
        {TABS.map((t) => {
          const Cmp = Icon[t.icon];
          return (
            <button
              key={t.id}
              className={`tab ${tab === t.id ? 'active' : ''}`}
              style={{ height: 21, padding: '0 5px', fontSize: 10.5, gap: 4, flex: 'none' }}
              title={t.title}
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              <Cmp size={10} /> {t.label}
            </button>
          );
        })}
      </div>
      {tool === 'terrain' && tab === 'inspector' ? <TerrainTools /> : (
        <>
          {tab === 'inspector' && <InspectorPanel />}
          {tab === 'material' && <MaterialEditor />}
          {tab === 'environment' && <WorldPanel />}
          {tab === 'physics' && <PhysicsPanel />}
          {tab === 'lab' && <PhysicsLabPanel />}
          {tab === 'scripts' && <ScriptsPanel />}
        </>
      )}
    </div>
  );
}
