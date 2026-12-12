import { useEffect, useRef, useState } from 'react';
import { library, type LibraryEntry } from '../state/libraryStore';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { idbGet } from '../storage/db';
import { unzipSync, strFromU8 } from 'fflate';

/**
 * The 3D library: everything the user ever uploaded, kept in IndexedDB so it is
 * still there after a reload, another project, or a browser restart. Files can
 * be dropped anywhere on the panel, picked with the button, or dragged straight
 * into the viewport.
 */
interface SketchModel { uid: string; name: string; viewerUrl?: string; embedUrl?: string; thumbnail?: string; thumbnails?: { images?: { url: string; width?: number }[] }; user?: { displayName?: string; username?: string }; license?: { label?: string }; isDownloadable?: boolean }

function sketchfabImage(model: SketchModel): string | undefined {
  return model.thumbnail ?? model.thumbnails?.images?.slice().sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url;
}

function SketchfabBrowser({ query, mode, onImported }: { query: string; mode: 'search' | 'likes'; onImported: (entry: LibraryEntry) => void }) {
  const [token, setToken] = useState('');
  const [models, setModels] = useState<SketchModel[]>([]);
  const [previewModel, setPreviewModel] = useState<SketchModel | null>(null);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  useEffect(() => { void idbGet<{key:string; value:string}>('kv', 'sketchfab:token').then((v) => { if (v?.value) setToken(v.value); }); }, []);
  const search = async () => {
    if (!query.trim()) return;
    const requestId = ++sequence.current;
    setBusy('search'); setError(''); setModels([]); setNextPage(null);
    try {
      const url = new URL('https://api.sketchfab.com/v3/search');
      url.searchParams.set('type', 'models'); url.searchParams.set('q', query.trim()); url.searchParams.set('count', '24');
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Sketchfab search returned ${response.status}`);
      const data = await response.json();
      if (requestId === sequence.current) { setModels(data.results ?? []); setNextPage(data.next ?? null); }
    } catch (e) { if (requestId === sequence.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (requestId === sequence.current) setBusy(null); }
  };
  useEffect(() => {
    if (mode !== 'likes') return;
    let active = true;
    const loadLikes = async () => {
      if (!token.trim()) { setModels([]); setError('Add and save your Sketchfab API token to show your liked models.'); return; }
      try {
        const auth = token.trim().startsWith('Bearer ') || token.trim().startsWith('Token ') ? token.trim() : `Token ${token.trim()}`;
        const response = await fetch('https://api.sketchfab.com/v3/me/likes', { headers: { Authorization: auth } });
        if (!response.ok) throw new Error(`Could not load Sketchfab likes (${response.status}). Check that your saved token is valid.`);
        const data = await response.json();
        if (active) { setModels(data.results ?? []); setNextPage(data.next ?? null); setError(''); }
      } catch (e) { if (active) setError(e instanceof Error ? e.message : String(e)); }
    };
    void loadLikes();
    const interval = window.setInterval(() => { if (document.visibilityState === 'visible') void loadLikes(); }, 30000);
    const onFocus = () => { if (document.visibilityState === 'visible') void loadLikes(); };
    window.addEventListener('focus', onFocus);
    return () => { active = false; window.clearInterval(interval); window.removeEventListener('focus', onFocus); };
  }, [mode, token]);
  useEffect(() => {
    if (mode !== 'search') return;
    if (!query.trim()) { setModels([]); setNextPage(null); setError(''); setBusy(null); return; }
    const timer = window.setTimeout(() => void search(), 550);
    return () => window.clearTimeout(timer);
    // Search is intentionally debounced while the user types in the one library-wide field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, mode]);
  const loadMore = async () => {
    if (!nextPage || busy) return;
    setBusy('more');
    try {
      const response = await fetch(nextPage);
      if (!response.ok) throw new Error(`Sketchfab search returned ${response.status}`);
      const data = await response.json(); setModels((old) => [...old, ...(data.results ?? [])]); setNextPage(data.next ?? null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  const download = async (model: SketchModel) => {
    if (!token.trim()) { setError('Add your Sketchfab API/OAuth token first. Downloads require your authenticated account and creator permission.'); return; }
    setBusy(model.uid); setError('');
    try {
      const auth = token.trim().startsWith('Bearer ') || token.trim().startsWith('Token ') ? token.trim() : `Token ${token.trim()}`;
      const response = await fetch(`https://api.sketchfab.com/v3/models/${encodeURIComponent(model.uid)}/download`, { headers: { Authorization: auth } });
      if (!response.ok) throw new Error(`Sketchfab download request failed (${response.status}); ensure your account is authorized to download this model.`);
      const data = await response.json();
      if (!data.gltf?.url) throw new Error('Sketchfab did not provide a glTF download for this model.');
      const zipResponse = await fetch(data.gltf.url);
      if (!zipResponse.ok) throw new Error(`Model archive download failed (${zipResponse.status})`);
      const files = unzipSync(new Uint8Array(await zipResponse.arrayBuffer()));
      const gltfPath = Object.keys(files).find((p) => p.toLowerCase().endsWith('.gltf'));
      if (!gltfPath) throw new Error('Downloaded archive has no glTF scene.');
      const gltf = JSON.parse(strFromU8(files[gltfPath])) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
      const folder = gltfPath.includes('/') ? gltfPath.slice(0, gltfPath.lastIndexOf('/') + 1) : '';
      const embed = (uri?: string) => {
        if (!uri || uri.startsWith('data:') || /^(https?:|\/\/)/.test(uri)) return;
        const bytes = files[folder + decodeURIComponent(uri)];
        if (!bytes) return;
        const ext = uri.split('.').pop()?.toLowerCase();
        const mime = ext === 'bin' ? 'application/octet-stream' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'application/octet-stream';
        const binary = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
        return `data:${mime};base64,${btoa(binary)}`;
      };
      gltf.buffers?.forEach((b) => { const dataUri = embed(b.uri); if (dataUri) b.uri = dataUri; });
      gltf.images?.forEach((i) => { const dataUri = embed(i.uri); if (dataUri) i.uri = dataUri; });
      const filename = `${model.name.replace(/[^a-z0-9-_]+/gi, '-').slice(0,60) || model.uid}.gltf`;
      const file = new File([JSON.stringify(gltf)], filename, { type: 'model/gltf+json' });
      const entry = await library.addFile(file, 'sketchfab');
      if (!entry) throw new Error(library.get().error ?? 'Could not save model in local library.');
      entry.tags = [...new Set([...entry.tags, 'sketchfab'])];
      entry.meta = { ...(entry.meta ?? {}), creator: model.user?.displayName ?? model.user?.username ?? 'Sketchfab creator', license: model.license?.label ?? 'Check model page', sourceUrl: model.viewerUrl ?? `https://sketchfab.com/3d-models/${model.uid}` };
      await library.addRecord(entry); onImported(entry);
      // Remove a downloaded catalog result from this view; it now lives under Project / Models.
      setModels((items) => items.filter((item) => item.uid !== model.uid));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  if (mode === 'search' && !query.trim()) return null;
  return <div className="sketchfab-results" data-testid="sketchfab-browser">
    <div className="row-between"><strong>{mode === 'likes' ? 'Models you liked on Sketchfab' : `Sketchfab matches for “${query}”`}</strong><span className="dim">{busy === 'search' ? 'Searching catalog…' : models.length ? `${models.length} models` : mode === 'likes' ? 'Synced from your account' : 'Sketchfab public catalog'}</span></div>
    <div className="dim" style={{ fontSize: 9, marginTop: 7 }}>{mode === 'likes' ? 'Automatically checks for new likes every 30 seconds while this tab is open.' : 'Public Sketchfab results · authorized downloads save to Project / Models.'}</div>
    {error && <div role="alert" style={{ color: 'var(--warn)', fontSize: 10, marginTop: 5 }}>{error}</div>}
    {busy === 'search' && !models.length && <div className="sketchfab-loading"><span className="spinner" /> Looking through Sketchfab…</div>}
    {!busy && !error && !models.length && <div className="dim" style={{ padding: '12px 2px', fontSize: 10 }}>{mode === 'likes' ? 'No liked models found yet. Like models in Sketchfab and they will appear here on the next sync.' : 'No matching models. Try another search term.'}</div>}
    {models.length > 0 && <div className="sketchfab-grid">{models.map((m) => <div key={m.uid} className="sketchfab-card" onClick={() => setPreviewModel(m)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setPreviewModel(m); }} title="Click to view this model in 3D"><img src={sketchfabImage(m)} alt="" /><div className="sketchfab-card-info"><strong title={m.name}>{m.name}</strong><small>{m.user?.displayName ?? m.user?.username} · {m.license?.label ?? 'check license'}</small><button className="btn xs" onClick={(e) => { e.stopPropagation(); void download(m); }} disabled={busy !== null || !m.isDownloadable}>{busy === m.uid ? 'Saving…' : m.isDownloadable ? 'Download' : 'View only'}</button></div></div>)}</div>}
    {nextPage && <button className="btn sm" style={{ marginTop: 8, width: '100%' }} onClick={() => void loadMore()} disabled={busy !== null}>{busy === 'more' ? 'Loading…' : 'Load more models'}</button>}
    {previewModel && <div className="model-preview-backdrop" role="presentation" onClick={() => setPreviewModel(null)}><section className="model-preview-modal" role="dialog" aria-modal="true" aria-label={`${previewModel.name} 3D preview`} onClick={(e) => e.stopPropagation()}><header><div><strong>{previewModel.name}</strong><small>{previewModel.user?.displayName ?? previewModel.user?.username ?? 'Sketchfab creator'} · {previewModel.license?.label ?? 'Check model license'}</small></div><button className="btn xs" onClick={() => setPreviewModel(null)}>Close</button></header><iframe title={`${previewModel.name} interactive 3D model`} src={`https://sketchfab.com/models/${encodeURIComponent(previewModel.uid)}/embed?autostart=1&ui_theme=dark`} allow="autoplay; fullscreen; xr-spatial-tracking; accelerometer; gyroscope; magnetometer" allowFullScreen /></section></div>}
  </div>;
}

export function LibraryPanel() {
  const log = useEditor((s) => s.log);
  const toast = useEditor((s) => s.setToast);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [catalogMode, setCatalogMode] = useState<'search' | 'likes'>('search');

  useEffect(() => {
    void library.load();
    void library.requestDurable();
  }, []);

  return (
    <div className="col sketchfab-only-view" style={{ height: '100%', minHeight: 0 }} data-testid="library-panel">
      <div className="library-toolbar">
        <div className="row gap-6"><span className="library-title">Sketchfab Asset View</span><span className="chip">{catalogMode === 'likes' ? 'MY LIKES' : 'CATALOG'}</span></div>
        <div className="row gap-4"><button className={`btn xs ${catalogMode === 'search' ? 'active' : ''}`} onClick={() => setCatalogMode('search')}>Search</button><button className={`btn xs ${catalogMode === 'likes' ? 'active' : ''}`} onClick={() => setCatalogMode('likes')}>♥ My likes</button></div>
        {catalogMode === 'search' && <label className="library-search"><Icon.Search size={12} /><input value={libraryQuery} onChange={(e) => setLibraryQuery(e.target.value)} placeholder="Search Sketchfab models…" aria-label="Search Sketchfab models" /><kbd>/</kbd></label>}
        <div className="grow" />
        <span className="dim" style={{ fontSize: 9 }}>{catalogMode === 'likes' ? 'Your Sketchfab favorites sync automatically' : 'Search results appear here · downloads go to Project / Models'}</span>
      </div>

      <SketchfabBrowser query={libraryQuery} mode={catalogMode} onImported={(entry) => {
        const store = useEditor.getState();
        if (!store.doc.assets.some((asset) => asset.id === entry.id)) store.addAsset(entry);
        log('info', 'library', `Saved Sketchfab model ${entry.name} to Project / Models`);
        toast(`Downloaded ${entry.name} · saved in Project / Models`, 'success');
      }} />

      {catalogMode === 'search' && !libraryQuery.trim() && <div className="catalog-start-state"><Icon.Search size={21} /><strong>Search the Sketchfab catalog</strong><span>Type a model name above. Click a result to inspect it in 3D, or use Download to add it to Project / Models.</span></div>}
    </div>
  );
}
