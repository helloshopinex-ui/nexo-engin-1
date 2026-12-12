import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useHtmlGame, buildRunDocument } from '../state/htmlGameStore';
import { CodeArea } from './CodeArea';
import { Icon } from './Icons';

/**
 * HTML game surface: upload → it opens and runs → edit it here.
 *
 * Layout is a split: the game on top (an iframe with `sandbox="allow-scripts"`,
 * so its scripts run but it cannot reach the editor), the source below. Uploading
 * a file is enough to start it — there is no separate "open" step, because the
 * file the user picked *is* the thing they asked to open.
 *
 * The source is edited in a real code editor (highlighted textarea) and written
 * into the project document, so Save / autosave / the share link / the export
 * zip all carry it. "Apply & run" restarts the frame; a live console shows the
 * game's own `console.*` calls and errors, which is what makes editing actually
 * debuggable.
 */
export function HtmlGamePanel() {
  const game = useEditor((s) => s.doc.game.htmlGame);
  const docName = useEditor((s) => s.doc.name);
  const { running, reloadKey, errors, lines, lastMessage } = useHtmlGame();
  const upload = useHtmlGame((s) => s.upload);
  const play = useHtmlGame((s) => s.play);
  const stop = useHtmlGame((s) => s.stop);
  const reload = useHtmlGame((s) => s.reload);
  const clear = useHtmlGame((s) => s.clear);
  const download = useHtmlGame((s) => s.download);
  const setSource = useHtmlGame((s) => s.setSource);
  const noteMessage = useHtmlGame((s) => s.noteMessage);
  const noteError = useHtmlGame((s) => s.noteError);

  const [draft, setDraft] = useState(game?.source ?? '');
  const [dirty, setDirty] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [tab, setTab] = useState<'split' | 'game' | 'code'>('split');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Follow the document when it changes underneath us (upload, share-link load,
  // undo) but never clobber unsaved keystrokes.
  useEffect(() => {
    if (!dirty) setDraft(game?.source ?? '');
  }, [game?.source, game?.id, dirty]);

  const runDocument = useMemo(() => (game ? buildRunDocument(game.source) : ''), [game?.source, game?.id, game]);

  const applyAndRun = () => {
    if (!game) return;
    setSource(draft, { persist: true });
    setDirty(false);
    reload();
  };

  const pick = async (file: File | undefined | null) => {
    if (!file) return;
    await upload(file);
    setDirty(false);
  };

  const lineCount = useMemo(() => draft.split('\n').length, [draft]);
  const sizeKb = game ? Math.max(1, Math.round((game.size || game.source.length) / 1024)) : 0;

  return (
    <div
      className="col"
      style={{ height: '100%', minHeight: 0 }}
      data-testid="html-panel"
      onDragOver={(e) => {
        e.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropActive(false);
        void pick(e.dataTransfer.files?.[0]);
      }}
    >
      {/* Toolbar */}
      <div
        className="row gap-6"
        style={{ height: 32, flex: 'none', padding: '0 8px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)' }}
      >
        <input
          ref={fileRef}
          type="file"
          accept=".html,.htm,text/html"
          aria-label="Upload HTML game file"
          data-testid="html-upload"
          style={{ display: 'none' }}
          onChange={(e) => void pick(e.target.files?.[0])}
        />
        <button className="btn xs primary" onClick={() => fileRef.current?.click()} data-testid="html-upload-btn">
          <Icon.Folder size={11} /> {game ? 'Replace file' : 'Upload HTML'}
        </button>

        {game && (
          <>
            <span className="chip ok" title="Stored in the project document — saved, shared and exported with it">
              {game.name}
            </span>
            <span className="dim mono" style={{ fontSize: 9.5 }}>
              {sizeKb} KB · {lineCount} lines · run {game.runs}
            </span>
            <div style={{ width: 1, height: 16, background: 'var(--line-strong)' }} />
            <button className="btn xs" onClick={play} data-testid="html-play">
              <Icon.Play size={10} /> {running ? 'Restart' : 'Play'}
            </button>
            <button className="btn xs" onClick={applyAndRun} disabled={!dirty} data-testid="html-apply">
              <Icon.Check size={10} /> Apply &amp; run
            </button>
            {running ? (
              <button className="btn xs" onClick={stop} data-testid="html-stop">
                <Icon.Stop size={10} /> Stop
              </button>
            ) : null}
            <button className="btn xs" onClick={download} title="Download the HTML file">
              <Icon.Export size={10} /> .html
            </button>
          </>
        )}

        <div className="grow" />

        {game && (
          <div className="row gap-2">
            {(['split', 'game', 'code'] as const).map((mode) => (
              <button
                key={mode}
                className={`tab ${tab === mode ? 'active' : ''}`}
                style={{ height: 20, fontSize: 10 }}
                onClick={() => setTab(mode)}
                aria-pressed={tab === mode}
              >
                {mode === 'split' ? 'Split' : mode === 'game' ? 'Game' : 'Code'}
              </button>
            ))}
            <button
              className="icon-btn"
              title="Remove the HTML game from this project"
              aria-label="Remove HTML game"
              onClick={() => {
                if (window.confirm(`Remove ${game.name} from this project?`)) {
                  clear();
                  setDraft('');
                }
              }}
            >
              <Icon.Trash size={11} />
            </button>
          </div>
        )}
      </div>

      {!game && (
        <div style={{ flex: 1, display: 'grid', placeItems: 'center', padding: 24 }}>
          <div
            style={{
              maxWidth: 520,
              textAlign: 'center',
              border: `1px dashed ${dropActive ? 'var(--accent)' : 'var(--line-strong)'}`,
              borderRadius: 8,
              padding: '28px 26px',
              background: dropActive ? 'var(--bg-2)' : 'transparent',
            }}
          >
            <Icon.Code size={22} style={{ opacity: 0.7 }} />
            <h2 style={{ fontSize: 14, margin: '10px 0 6px' }}>Open an HTML game</h2>
            <p className="muted" style={{ margin: '0 0 14px', lineHeight: 1.7, fontSize: 11.5 }}>
              Drop a self-contained <span className="mono">.html</span> file here (for example{' '}
              <span className="mono">somudrer-par-ban-realistic-v7.html</span>) — or pick one. It opens and runs
              immediately, and you can edit its source right here. The file is stored in this project, so it is
              saved, shared through the edit link and included in the export.
            </p>
            <button className="btn sm primary" onClick={() => fileRef.current?.click()}>
              <Icon.Folder size={11} /> Choose an HTML file
            </button>
            <p className="dim" style={{ margin: '12px 0 0', fontSize: 10, lineHeight: 1.6 }}>
              Runs sandboxed: the game cannot read this editor, your files or your account.
            </p>
          </div>
        </div>
      )}

      {game && (
        <div className="html-split" style={{ flexDirection: tab === 'split' ? 'row' : 'column' }}>
          {tab !== 'code' && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                className="row-between"
                style={{ padding: '7px 10px', border: '1px solid var(--line)', borderRadius: 5, background: 'var(--bg-1)' }}
              >
                <span className="row gap-4" style={{ fontSize: 10.5 }}>
                  <span className={`chip ${running ? 'ok' : 'warn'}`}>{running ? 'running' : 'stopped'}</span>
                  <span className="dim mono truncate" style={{ maxWidth: 360 }}>
                    {lastMessage ?? 'waiting for the game…'}
                  </span>
                </span>
                <button className="btn xs" onClick={reload} aria-label="Reload the game">
                  <Icon.Undo size={10} /> Reload
                </button>
              </div>
              {running ? (
                <iframe
                  key={reloadKey}
                  ref={frameRef}
                  className="html-run-frame"
                  title={`${game.name} · running`}
                  data-testid="html-frame"
                  // Scripts yes, same-origin no: the game runs, the editor stays safe.
                  sandbox="allow-scripts allow-pointer-lock allow-downloads"
                  srcDoc={runDocument}
                />
              ) : (
                <div style={{ flex: 1, display: 'grid', placeItems: 'center', border: '1px solid var(--line)', borderRadius: 5 }}>
                  <button className="btn sm primary" onClick={play}>
                    <Icon.Play size={11} /> Run {game.name}
                  </button>
                </div>
              )}
            </div>
          )}

          {tab !== 'game' && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="row-between" style={{ fontSize: 10.5 }}>
                <span className="eyebrow" style={{ margin: 0 }}>
                  Source {dirty && <span className="chip warn" style={{ marginLeft: 6 }}>unsaved</span>}
                </span>
                <span className="row gap-4">
                  <button className="btn xs" onClick={() => setDraft(game.source)} disabled={!dirty}>
                    Revert
                  </button>
                  <button className="btn xs" onClick={() => setSource(draft, { persist: true })} disabled={!dirty} data-testid="html-save">
                    <Icon.Save size={10} /> Save
                  </button>
                </span>
              </div>
              <CodeArea
                ariaLabel="HTML game source"
                testId="html-source"
                language="html"
                value={draft}
                onChange={(next) => {
                  setDraft(next);
                  setDirty(true);
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Console */}
      {game && (
        <div
          style={{ flex: 'none', maxHeight: 96, overflow: 'auto', borderTop: '1px solid var(--line)', padding: '4px 10px', background: 'var(--bg-0)' }}
          data-testid="html-console"
        >
          {lines.length === 0 && errors.length === 0 && (
            <span className="dim mono" style={{ fontSize: 9.5 }}>
              console is quiet · {docName} — the game’s own console.log() shows up here
            </span>
          )}
          {lines.slice(0, 12).map((line, index) => (
            <div
              key={`${line.at}-${index}`}
              className="mono"
              style={{
                fontSize: 9.5,
                color:
                  line.kind === 'error'
                    ? 'var(--danger, #ff6b6b)'
                    : line.kind === 'warn'
                      ? 'var(--warn, #f2c14e)'
                      : line.kind === 'ready'
                        ? 'var(--accent, #7fd7ff)'
                        : 'var(--text-2, #9fb3c8)',
              }}
            >
              {line.kind === 'ready' ? '▸ ' : `${line.kind === 'warn' ? '⚠' : '›'} `}
              {line.text}
            </div>
          ))}
          {/* Errors raised outside the bridge (frame errors) still surface here. */}
          {errors
            .filter((error) => !lines.some((line) => line.kind === 'error' && line.text === error))
            .slice(0, 6)
            .map((error, index) => (
              <div key={`err-${index}`} className="mono" style={{ fontSize: 9.5, color: 'var(--danger, #ff6b6b)' }}>
                {error}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
