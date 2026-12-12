import { useEffect, useSyncExternalStore } from 'react';
import { library } from '../state/libraryStore';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { formatBytes } from '../engine/math';

/** Compact right-dock preview, mirroring the asset preview pane in a DCC editor. */
export function AssetPreviewDock() {
  const state = useSyncExternalStore((cb) => library.subscribe(cb), () => library.get(), () => library.get());
  const setBottomTab = useEditor((s) => s.setBottomTab);
  useEffect(() => { void library.load(); }, []);
  const model = state.entries.find((entry) => entry.kind === 'model' && entry.preview);
  return <section className="asset-preview-dock" aria-label="Asset preview" data-testid="asset-preview-dock">
    <header><span>Asset preview</span><span className="dim">{model ? 'LOCAL MODEL' : 'LIBRARY'}</span></header>
    {model ? <>
      <div className="asset-preview-image"><img src={model.preview} alt={`${model.name} preview`} /></div>
      <div className="asset-preview-meta"><strong title={model.name}>{model.name}</strong><small>{formatBytes(model.size)} · {model.source}</small></div>
    </> : <button className="asset-preview-empty" onClick={() => setBottomTab('library')}><Icon.CubeBox size={22}/><span>Choose a model from Asset View</span></button>}
  </section>;
}
