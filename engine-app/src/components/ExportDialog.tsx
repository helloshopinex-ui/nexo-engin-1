import { useState } from 'react';
import { useEditor } from '../state/editorStore';
import { downloadBlob, exportProjectFile, exportWebBuild } from '../export/webExporter';
import { Modal } from './ui';
import { Icon } from './Icons';
import { formatBytes } from '../engine/math';
import type { ExportResult } from '../export/webExporter';

/**
 * Export dialog. The HTML5 target builds a real, runnable zip in the browser;
 * native targets are clearly marked as requiring the cloud build service.
 */
export function ExportDialog({ onClose }: { onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const log = useEditor((s) => s.log);
  const toast = useEditor((s) => s.setToast);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<ExportResult | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await exportWebBuild({
        project: doc,
        onProgress: (pct, msg) => {
          setProgress(pct);
          setMessage(msg);
        },
      });
      setResult(res);
      log('info', 'export', `Web build created · ${res.fileCount} files · ${formatBytes(res.size)}`);
      for (const w of res.warnings) log('warn', 'export', w);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log('error', 'export', msg);
      toast(`Export failed: ${msg}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Export"
      size="md"
      onClose={onClose}
      labelledBy="nexo-export-title"
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Close</button>
          {result && (
            <button className="btn primary" onClick={() => downloadBlob(result.blob, result.fileName)}>
              <Icon.Download size={12} /> Download {result.fileName}
            </button>
          )}
        </>
      }
    >
      <div className="col gap-12">
        <div className="card" style={{ padding: 12 }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <div className="row gap-6">
              <span className="chip accent">HTML5</span>
              <span style={{ fontWeight: 600, fontSize: 12 }}>Web game build</span>
            </div>
            <span className="chip ok">functional</span>
          </div>
          <p className="muted" style={{ fontSize: 11, lineHeight: 1.65, margin: '0 0 8px' }}>
            Produces a self-contained zip with the compiled player runtime, serialised scene, HUD and
            referenced assets. Runs on WebGL2 everywhere and on WebGPU where the browser supports it.
            All {doc.entities.length} objects, {doc.game.uiScreens.reduce((s, u) => s + u.elements.length, 0)} HUD elements
            and {doc.assets.length} assets are included.
          </p>
          {busy && (
            <div style={{ marginBottom: 8 }}>
              <div style={{ height: 4, borderRadius: 2, background: '#242a33', overflow: 'hidden' }}>
                <div style={{ width: `${progress}%`, height: '100%', background: 'var(--accent)', transition: 'width .2s' }} />
              </div>
              <div className="dim" style={{ fontSize: 10, marginTop: 4 }}>{message}</div>
            </div>
          )}
          {result && (
            <div className="card" data-export-result style={{ padding: 8, background: 'rgba(63,174,122,.07)', borderColor: 'rgba(63,174,122,.35)', marginBottom: 8 }}>
              <div className="row gap-6" style={{ color: '#86dcae', fontSize: 11, fontWeight: 600 }}>
                <Icon.Check size={13} /> Build ready · {result.fileCount} files · {formatBytes(result.size)}
              </div>
              {result.warnings.length > 0 && (
                <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 10.5, color: 'var(--text-3)', lineHeight: 1.6 }}>
                  {result.warnings.map((w) => <li key={w}>{w}</li>)}
                </ul>
              )}
            </div>
          )}
          <div className="row gap-4">
            <button className="btn primary sm" onClick={() => void run()} disabled={busy} data-nexo-action="build-web">
              {busy ? <span className="spinner" /> : <Icon.Export size={12} />} {result ? 'Rebuild' : 'Build web game'}
            </button>
            <button
              className="btn sm"
              onClick={() => downloadBlob(exportProjectFile(doc), `${doc.name.replace(/\s+/g, '-').toLowerCase()}.nexo.json`)}
              title="Source-control friendly project document"
            >
              <Icon.File size={12} /> Project file (.json)
            </button>
          </div>
        </div>

        <div className="card" style={{ padding: 12, opacity: 0.85 }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <div className="row gap-6">
              <span className="chip">Desktop</span>
              <span style={{ fontWeight: 600, fontSize: 12 }}>Windows build</span>
            </div>
            <span className="chip warn">planned</span>
          </div>
          <p className="dim" style={{ fontSize: 10.5, lineHeight: 1.65, margin: 0 }}>
            Native desktop packaging requires the Nexo build service (Electron/Tauri shell + the same
            web runtime). It is intentionally not presented as a working local export.
          </p>
        </div>

        <div className="card" style={{ padding: 12, opacity: 0.85 }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <div className="row gap-6">
              <span className="chip">Mobile</span>
              <span style={{ fontWeight: 600, fontSize: 12 }}>Android build</span>
            </div>
            <span className="chip warn">planned</span>
          </div>
          <p className="dim" style={{ fontSize: 10.5, lineHeight: 1.65, margin: 0 }}>
            Android packaging (WebView + asset bundle) runs through the same cloud build service once a
            backend is configured. The HTML5 build already runs on mobile browsers.
          </p>
        </div>
      </div>
    </Modal>
  );
}
