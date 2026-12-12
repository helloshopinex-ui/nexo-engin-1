import { useEffect, useRef, useState } from 'react';
import { useShare } from '../state/shareStore';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';

/**
 * The share/edit link, in the top bar.
 *
 * One click puts a real, copyable URL on the clipboard. That URL is all a GPT
 * needs: it opens the live editor for a human, and it resolves to a full-access
 * HTTP document for an agent (`GET` / `PATCH` / `POST` on `/api/share/<id>`), so
 * "give this to an AI and let it edit everything" is a fact about the link rather
 * than a promise in a tooltip.
 *
 * The field is select-and-copy friendly on purpose: agents and humans both paste
 * it, and a read-only input with the whole URL visible beats a hidden token.
 */
export function ShareLink() {
  const { url, publish, syncing, offline, error, rev } = useShare();
  const toast = useEditor((s) => s.setToast);
  const log = useEditor((s) => s.log);
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(id);
  }, [copied]);

  const create = async () => {
    const next = await publish();
    if (!next) return;
    await copy(next);
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast('Edit link copied — paste it into any AI', 'success');
      log('info', 'share', 'Edit link copied to the clipboard');
    } catch {
      // Clipboard permission denied: select the text so Ctrl+C still works.
      inputRef.current?.select();
      toast('Press Ctrl+C to copy the link', 'info');
    }
  };

  return (
    <div className="row gap-4" data-testid="share-link" style={{ alignItems: 'center' }}>
      <button
        className={`btn xs ${url ? '' : 'primary'}`}
        style={{ height: 24, gap: 5, whiteSpace: 'nowrap' }}
        onClick={() => void (url ? copy(url) : create())}
        disabled={syncing}
        title="Copies a URL that lets any AI edit this whole scene"
        data-nexo-action="share-link"
        aria-label={url ? 'Copy edit link' : 'Create edit link'}
      >
        {syncing ? <span className="spinner" /> : url ? (copied ? <Icon.Check size={11} /> : <Icon.Link size={11} />) : <Icon.Link size={11} />}
        {syncing ? 'Publishing…' : copied ? 'Copied' : url ? 'Copy edit link' : 'Share edit link'}
      </button>

      {url && (
        <input
          ref={inputRef}
          className="input mono"
          readOnly
          value={url}
          aria-label="Edit link URL"
          data-testid="share-url"
          onFocus={(e) => e.currentTarget.select()}
          style={{ height: 24, width: 260, fontSize: 10.5 }}
          title={`${offline ? 'Offline snapshot' : `Live document · revision ${rev}`} · full edit access for any AI`}
        />
      )}

      {url && (
        <span
          className={`chip ${offline ? 'warn' : 'ok'}`}
          title={offline ? error ?? 'Server offline' : 'Any agent holding this link can add, edit and delete objects'}
          data-testid="share-mode"
        >
          {offline ? 'snapshot' : 'live · full access'}
        </span>
      )}
    </div>
  );
}
