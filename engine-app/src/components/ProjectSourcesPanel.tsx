import { useMemo } from 'react';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';

/** Project-side folder tree for the lower-left workspace pane. */
export function ProjectSourcesPanel() {
  const assets = useEditor((s) => s.doc.assets);
  const projectName = useEditor((s) => s.doc.name);
  const setTab = useEditor((s) => s.setBottomTab);
  const groups = useMemo(() => [
    { title: 'Models', kind: 'model' },
    { title: 'Materials & Textures', kind: 'texture' },
    { title: 'Audio', kind: 'audio' },
  ].map((group) => ({ ...group, items: assets.filter((a) => a.kind === group.kind) })), [assets]);
  return <section className="project-sources" aria-label="Project source browser">
    <header><span>Project</span><span className="dim">{assets.length} assets</span></header>
    <div className="project-source-tree">
      <div className="source-root"><Icon.Folder size={11}/> {projectName}</div>
      {groups.map((group) => <details key={group.title} open>
        <summary><Icon.Folder size={11}/><span>{group.title}</span><small>{group.items.length}</small></summary>
        {group.items.length ? group.items.slice(0, 40).map((asset) => <button key={asset.id} title={asset.name} onClick={() => setTab('assets')}><Icon.CubeBox size={10}/><span>{asset.name}</span></button>) : <div className="source-empty">Empty</div>}
      </details>)}
      <button className="source-library-link" onClick={() => setTab('assets')}><Icon.Folder size={11}/> Open project assets</button>
    </div>
  </section>;
}
