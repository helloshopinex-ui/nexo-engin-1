import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useSession } from '../state/session';
import { LocalProjectStore } from '../storage/projectStore';
import { createProjectDocument, createStarterScene } from '../engine/factories';
import { importProjectFile } from '../export/webExporter';
import { Icon } from './Icons';
import { formatBytes, relativeTime } from '../engine/math';
import type { ProjectDocument, ProjectSummary } from '../engine/types';

/**
 * Project hub.
 *
 * Lists every project in the workspace straight from IndexedDB, creates new
 * scenes (blank or from the studio starter), imports `.nexo` files, restores
 * version history and deletes projects. It is deliberately a plain grid so it
 * stays usable on low-end hardware.
 */
export function ProjectHub({
  onOpen,
  onSignOut,
  onOpenSettings,
}: {
  onOpen: (doc: ProjectDocument) => void;
  onSignOut: () => void;
  onOpenSettings: () => void;
}) {
  const user = useSession((s) => s.user);
  const workspace = useSession((s) => s.workspace);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const store = useMemo(
    () => (workspace && user ? new LocalProjectStore(workspace.id, user.id) : null),
    [workspace, user],
  );

  const refresh = async () => {
    if (!store) return;
    try {
      setProjects(await store.list());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  const create = async (starter: boolean) => {
    if (!store) return;
    setBusy('create');
    try {
      const doc = starter ? createProjectDocument('Untitled scene', createStarterScene()) : createProjectDocument('Untitled project');
      await store.save(doc, { forceVersion: true, label: 'Created' });
      onOpen(doc);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const open = async (id: string) => {
    if (!store) return;
    setBusy(id);
    try {
      const doc = await store.get(id);
      if (!doc) {
        setError('That project could not be read from local storage.');
        return;
      }
      onOpen(doc);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (summary: ProjectSummary) => {
    if (!store) return;
    if (!window.confirm(`Delete “${summary.name}” and its version history? This cannot be undone.`)) return;
    await store.delete(summary.id);
    await refresh();
    useEditor.getState().log('warn', 'projects', `Deleted ${summary.name}`);
  };

  const duplicate = async (summary: ProjectSummary) => {
    if (!store) return;
    const doc = await store.get(summary.id);
    if (!doc) return;
    const copy = { ...structuredClone(doc), id: `prj_${Math.random().toString(36).slice(2, 10)}`, name: `${doc.name} copy`, updatedAt: Date.now() };
    await store.save(copy, { forceVersion: true, label: 'Duplicated' });
    await refresh();
  };

  const importFile = async (file: File) => {
    if (!store) return;
    setBusy('import');
    try {
      const text = await file.text();
      const doc = importProjectFile(text);
      await store.save(doc, { forceVersion: true, label: 'Imported' });
      await refresh();
      onOpen(doc);
    } catch (err) {
      setError(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const filtered = (projects ?? []).filter((p) => !query || p.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="hub">
      <header className="hub-head">
        <div className="row gap-8">
          <img src="/nexo-mark-white.svg" alt="" style={{ width: 22, height: 22 }} />
          <span style={{ fontWeight: 700, letterSpacing: '0.14em', fontSize: 12 }}>NEXO</span>
          <span className="chip">{workspace?.name ?? 'Workspace'}</span>
        </div>
        <div className="grow" />
        <div className="row gap-4">
          <div className="row gap-4" style={{ background: 'var(--bg-2)', border: '1px solid var(--line)', borderRadius: 5, padding: '0 8px', height: 26, width: 210 }}>
            <Icon.Search size={11} style={{ color: 'var(--text-4)' }} />
            <input
              className="input" style={{ border: 'none', background: 'transparent', padding: 0 }}
              placeholder="Search projects" aria-label="Search projects"
              value={query} onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button className="btn sm" onClick={() => fileRef.current?.click()}>
            <Icon.Upload size={11} /> Import
          </button>
          <button className="btn sm primary" onClick={() => create(true)} disabled={busy === 'create'}>
            <Icon.Plus size={11} /> New project
          </button>
          <button className="icon-btn" aria-label="Settings" onClick={onOpenSettings}><Icon.Settings size={13} /></button>
          <div className="row gap-4">
            <span className="dim" style={{ fontSize: 10.5 }}>{user?.displayName}</span>
            <button className="icon-btn" aria-label="Sign out" onClick={onSignOut}><Icon.Logout size={13} /></button>
          </div>
        </div>
        <input
          ref={fileRef} type="file" accept=".nexo,.json" style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }}
        />
      </header>

      <div className="hub-body">
        {error && (
          <div className="error-banner" style={{ maxWidth: 720, marginBottom: 14 }} role="alert">
            {error}
            <button className="btn ghost xs" style={{ marginLeft: 8 }} onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}

        <section className="hub-hero">
          <div className="hub-hero-content">
            <div className="hub-kicker"><span className="hub-kicker-dot" /> NEXO ENGINE · CREATOR STUDIO</div>
            <h1>Build worlds.<br /><span>Make them feel real.</span></h1>
            <p>A complete 3D game studio for scenes, assets, weather, physics and AI-assisted creation.</p>
            <div className="row gap-8" style={{ marginTop: 18 }}>
              <button className="btn primary hub-cta" onClick={() => create(true)} disabled={busy === 'create'}><Icon.Plus size={13} /> Start creating</button>
              <button className="btn hub-secondary" onClick={() => create(false)} disabled={busy === 'create'}><Icon.File size={12} /> Blank project</button>
            </div>
          </div>
          <div className="hub-hero-stats">
            <div><strong>{projects?.length ?? '—'}</strong><span>Projects</span></div>
            <i />
            <div><strong>Local</strong><span>Private workspace</span></div>
            <i />
            <div><strong>AI + 3D</strong><span>Ready to build</span></div>
          </div>
        </section>

        <div className="row-between hub-section-head">
          <div>
            <h2>Recent projects</h2>
            <p className="dim" style={{ marginTop: 3, fontSize: 11 }}>
              {projects === null ? 'Loading your workspace…' : `${projects.length} project${projects.length === 1 ? '' : 's'} on this device`}
            </p>
          </div>
          <div className="row gap-4">
            <button className="btn xs" onClick={() => void refresh()}><Icon.Refresh size={10} /> Refresh</button>
          </div>
        </div>

        {projects === null && (
          <div className="empty-state"><span className="spinner" /> Loading projects…</div>
        )}

        {projects !== null && filtered.length === 0 && (
          <div className="empty-state" style={{ height: 260 }}>
            <Icon.Folder size={26} />
            <div>{query ? 'No matching projects' : 'No projects yet'}</div>
            <div>Start from the studio scene to see a fully lit, lit-PBR setup you can take apart.</div>
            <button className="btn sm primary" onClick={() => create(true)}><Icon.Plus size={11} /> Create the starter scene</button>
          </div>
        )}

        <div className="hub-grid">
          {filtered.map((p) => (
            <div key={p.id} className="project-card" role="button" tabIndex={0}
              onClick={() => void open(p.id)}
              onKeyDown={(e) => { if (e.key === 'Enter') void open(p.id); }}
              aria-label={`Open ${p.name}`}
            >
              <div className="project-thumb">
                {p.thumbnail ? <img src={p.thumbnail} alt="" /> : <Icon.Cube size={28} />}
              </div>
              <div className="row-between">
                <span className="truncate" style={{ fontWeight: 600, fontSize: 12 }}>{p.name}</span>
                {busy === p.id && <span className="spinner" />}
              </div>
              <div className="row-between">
                <span className="dim" style={{ fontSize: 10 }}>{p.entityCount} objects · v{p.version}</span>
                <span className="dim" style={{ fontSize: 10 }}>{relativeTime(p.updatedAt)}</span>
              </div>
              <div className="row gap-2" style={{ borderTop: '1px solid var(--line)', paddingTop: 6 }}>
                <button className="btn ghost xs" onClick={(e) => { e.stopPropagation(); void duplicate(p); }} title="Duplicate"><Icon.Copy size={10} /> Copy</button>
                <div className="grow" />
                <button className="icon-btn" style={{ width: 20, height: 20 }} aria-label={`Delete ${p.name}`} onClick={(e) => { e.stopPropagation(); void remove(p); }}>
                  <Icon.Trash size={11} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <footer className="row-between" style={{ height: 34, padding: '0 20px', borderTop: '1px solid var(--line)', fontSize: 10, color: 'var(--text-4)' }}>
        <span className="row gap-4"><span className="dot ok" /> Local storage · {projects ? `${projects.length} projects` : '—'}</span>
        <span>Nexo Engine · {formatBytes(0)} cloud storage used · agent access available per workspace</span>
      </footer>
    </div>
  );
}
