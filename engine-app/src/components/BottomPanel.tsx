import { useEditor } from '../state/editorStore';
import { AssetPanel, AnimationPanel, BuildsPanel, ConsolePanel, DebugPanel, ProfilerPanel, TimelinePanel } from './BottomPanels';
import { LibraryPanel } from './LibraryPanel';
import type { BottomTab } from '../state/editorStore';

const TABS: { id: BottomTab; label: string }[] = [
  { id: 'assets', label: 'Project assets' },
  { id: 'library', label: 'Asset View' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'animation', label: 'Animation' },
  { id: 'console', label: 'Console' },
  { id: 'debug', label: 'Debugger' },
  { id: 'profiler', label: 'Profiler' },
  { id: 'builds', label: 'Builds' },
];

export function BottomPanel() {
  const tab = useEditor((s) => s.bottomTab);
  const setTab = useEditor((s) => s.setBottomTab);
  const collapsed = useEditor((s) => s.collapsed.bottom);
  const toggleCollapse = useEditor((s) => s.toggleCollapse);
  const errorCount = useEditor((s) => s.console.filter((c) => c.level === 'error').length);
  const warnCount = useEditor((s) => s.console.filter((c) => c.level === 'warn').length);

  return (
    <div className="panel-bottom" style={{ height: '100%' }}>
      <div className="panel-head" role="tablist" aria-label="Bottom panel">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'console' && errorCount > 0 && (
              <span className="chip danger" style={{ height: 14, fontSize: 8.5, padding: '0 4px' }}>{errorCount}</span>
            )}
            {t.id === 'console' && errorCount === 0 && warnCount > 0 && (
              <span className="chip warn" style={{ height: 14, fontSize: 8.5, padding: '0 4px' }}>{warnCount}</span>
            )}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button
          className="icon-btn"
          onClick={() => toggleCollapse('bottom')}
          title={collapsed ? 'Expand panel' : 'Collapse panel'}
          aria-label={collapsed ? 'Expand bottom panel' : 'Collapse bottom panel'}
        >
          <span style={{ transform: collapsed ? 'rotate(180deg)' : 'none', display: 'grid' }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m5 15 7-7 7 7" />
            </svg>
          </span>
        </button>
      </div>
      {!collapsed && (
        <div style={{ flex: 1, minHeight: 0 }}>
          {tab === 'assets' && <AssetPanel />}
          {tab === 'library' && <LibraryPanel />}
          {tab === 'timeline' && <TimelinePanel />}
          {tab === 'animation' && <AnimationPanel />}
          {tab === 'console' && <ConsolePanel />}
          {tab === 'debug' && <DebugPanel />}
          {tab === 'profiler' && <ProfilerPanel />}
          {tab === 'builds' && <BuildsPanel />}
        </div>
      )}
    </div>
  );
}
