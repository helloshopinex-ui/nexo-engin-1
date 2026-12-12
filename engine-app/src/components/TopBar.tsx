import { useEffect, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useSession } from '../state/session';
import { Icon } from './Icons';
import { ExportDialog } from './ExportDialog';
import { relativeTime } from '../engine/math';
import type { EditorTool } from '../engine/types';

const TOOLS: { id: EditorTool; label: string; icon: keyof typeof Icon; key: string }[] = [
  { id: 'select', label: 'Select (Q)', icon: 'Select', key: 'Q' },
  { id: 'move', label: 'Move (W)', icon: 'Move', key: 'W' },
  { id: 'rotate', label: 'Rotate (E)', icon: 'Rotate', key: 'E' },
  { id: 'scale', label: 'Scale (R)', icon: 'Scale', key: 'R' },
  { id: 'terrain', label: 'Terrain sculpt (T)', icon: 'Terrain', key: 'T' },
];

/**
 * Editor chrome: brand, project, transform tools, play controls, save state and
 * the account menu. Play/stop here are the same actions agents trigger through
 * `data-nexo-action`, so automated and human flows stay identical.
 */
export function TopBar({
  onOpenSettings,
  onOpenAgent,
  onOpenAI,
}: {
  onOpenSettings: () => void;
  onOpenAgent: () => void;
  onOpenAI: () => void;
}) {
  const doc = useEditor((s) => s.doc);
  const tool = useEditor((s) => s.tool);
  const setTool = useEditor((s) => s.setTool);
  const toolSpace = useEditor((s) => s.toolSpace);
  const setToolSpace = useEditor((s) => s.setToolSpace);
  const snapping = useEditor((s) => s.snapping);
  const toggleSnapping = useEditor((s) => s.toggleSnapping);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  // Subscribe to the version counter, not to the `canUndo()` function itself:
  // a function reference never changes identity, so the buttons would keep their
  // mount-time disabled state forever.
  const historyVersion = useEditor((s) => s.historyVersion);
  const saveStatus = useEditor((s) => s.saveStatus);
  const autosaveAt = useEditor((s) => s.autosaveAt);
  const perf = useEditor((s) => s.perf);
  const user = useSession((s) => s.user);
  const logout = useSession((s) => s.logout);
  const [exportOpen, setExportOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);

  const save = () => window.dispatchEvent(new CustomEvent('nexo:request-save'));
  useEffect(() => {
    const open = () => setExportOpen(true);
    window.addEventListener('nexo:open-export', open);
    return () => window.removeEventListener('nexo:open-export', open);
  }, []);

  const statusChip =
    saveStatus === 'saved' ? { cls: 'ok', text: autosaveAt ? `saved ${relativeTime(autosaveAt)}` : 'saved' }
    : saveStatus === 'saving' ? { cls: 'accent', text: 'saving…' }
    : saveStatus === 'error' ? { cls: 'danger', text: 'save failed' }
    : { cls: 'warn', text: 'unsaved' };

  return (
    <header className="topbar">
      {editingName ? (
        <input
          className="input"
          style={{ height: 24, width: 210, fontWeight: 600 }}
          autoFocus
          defaultValue={doc.name}
          aria-label="Project name"
          onBlur={(e) => {
            const next = e.target.value.trim() || doc.name;
            useEditor.getState().update('Rename project', (d) => { d.name = next; });
            setEditingName(false);
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      ) : (
        <button className="project-name" onClick={() => setEditingName(true)} title="Rename project">
          {doc.name}
        </button>
      )}

      <span className={`chip ${statusChip.cls}`}>
        {saveStatus === 'saving' && <span className="spinner" style={{ width: 8, height: 8 }} />}
        {statusChip.text}
      </span>

      <div className="grow" />

      <div className="tool-group" role="group" aria-label="Transform tools">
        {TOOLS.map((t) => {
          const Cmp = Icon[t.icon];
          return (
            <button
              key={t.id}
              className={`tool-btn ${tool === t.id ? 'active' : ''}`}
              title={t.label}
              aria-label={t.label}
              aria-pressed={tool === t.id}
              data-nexo-action={`tool-${t.id}`}
              onClick={() => setTool(t.id)}
            >
              <Cmp size={13} />
            </button>
          );
        })}
      </div>

      <button
        className={`btn xs ${toolSpace === 'local' ? 'active' : ''}`}
        style={{ height: 22 }}
        title="Toggle world / local orientation"
        onClick={() => setToolSpace(toolSpace === 'world' ? 'local' : 'world')}
      >
        {toolSpace === 'world' ? 'World' : 'Local'}
      </button>
      <button
        className={`tool-btn ${snapping ? 'active' : ''}`}
        title="Toggle snapping (0.5 m)"
        aria-label="Toggle snapping"
        aria-pressed={snapping}
        onClick={toggleSnapping}
      >
        <Icon.Magnet size={13} />
      </button>

      <div style={{ width: 1, height: 20, background: 'var(--line-strong)' }} />

      <button
        className="icon-btn" title="Undo (Ctrl+Z)" aria-label="Undo" data-nexo-action="undo"
        onClick={() => undo()} disabled={!useEditor.getState().canUndo()} data-history={historyVersion}
      >
        <Icon.Undo size={13} />
      </button>
      <button
        className="icon-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" data-nexo-action="redo"
        onClick={() => redo()} disabled={!useEditor.getState().canRedo()} data-history={historyVersion}
      >
        <Icon.Redo size={13} />
      </button>

      <div className="grow" />

      <div className="row gap-2">
        <button
          className="icon-btn"
          title="Build & share (cloud)"
          aria-label="Build web"
          data-nexo-action="builds-panel"
          onClick={() => useEditor.getState().setBottomTab('builds')}
        >
          <Icon.Cloud size={13} />
        </button>
        <button className="icon-btn ai-launch" title="AI orchestrator (Ctrl+J)" aria-label="AI orchestrator" data-nexo-action="ai" onClick={onOpenAI}>
          <Icon.Sparkle size={13} />
        </button>
        <button className="icon-btn" title="Agent access" aria-label="Agent access" data-nexo-action="agent" onClick={onOpenAgent}>
          <Icon.Agent size={13} />
        </button>
        <button className="icon-btn" title="Settings" aria-label="Settings" data-nexo-action="settings" onClick={onOpenSettings}>
          <Icon.Settings size={13} />
        </button>
        <button className="icon-btn" title="Save now (Ctrl+S)" aria-label="Save" onClick={save}>
          <Icon.Save size={13} />
        </button>

        <div style={{ width: 1, height: 20, background: 'var(--line-strong)' }} />

        <div className="row gap-4" title={user ? `${user.email}` : 'Signed out'}>
          <div
            style={{
              width: 22, height: 22, borderRadius: '50%', display: 'grid', placeItems: 'center',
              background: 'var(--bg-4)', border: '1px solid var(--line-strong)', fontSize: 9.5, fontWeight: 700, color: 'var(--text-2)',
            }}
          >
            {(user?.displayName ?? '?').slice(0, 2).toUpperCase()}
          </div>
          <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={logout}>
            <Icon.Logout size={13} />
          </button>
        </div>
      </div>

      <span className="sr-only" aria-live="polite">{perf ? `${perf.fps} frames per second` : ''}</span>

      {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} />}
    </header>
  );
}
