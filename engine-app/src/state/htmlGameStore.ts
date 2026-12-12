/**
 * HTML games — upload a self-contained `.html` file, run it, edit it.
 *
 * Why it lives in the project document
 * ------------------------------------
 * The source is stored on `doc.game.htmlGame` rather than in a component or the
 * library, because the HTML *is* the game: it has to travel with the project
 * (save, reload, share link, export zip). A file that lives only inside a
 * component disappears the moment the panel is unmounted.
 *
 * Model
 * -----
 *   htmlGame.source   the full HTML document, exactly as uploaded
 *   htmlGame.name     original file name (used for the export file name)
 *   htmlGame.openedAt last time it was opened
 *   htmlGame.runs      how many times it has been launched
 *
 * The source is executed in a sandboxed iframe (`sandbox="allow-scripts"`, no
 * `allow-same-origin`), so an uploaded game can never touch the editor's DOM,
 * cookies or IndexedDB — but its own scripts still run, which is the point.
 */
import { create } from 'zustand';
import { useEditor } from './editorStore';

export interface HtmlGame {
  id: string;
  name: string;
  source: string;
  size: number;
  openedAt: number;
  runs: number;
}

export interface HtmlConsoleLine {
  kind: 'info' | 'warn' | 'error' | 'ready';
  text: string;
  at: number;
}

interface HtmlGameState {
  /** True while the run/preview surface is showing the uploaded game. */
  running: boolean;
  /** Bumped on every play so the iframe remounts with fresh state. */
  reloadKey: number;
  /** Last runtime message posted by the game (`nexo:` protocol). */
  lastMessage: string | null;
  /** Errors surfaced by the console bridge, newest first. */
  errors: string[];
  /**
   * Every line the game's own `console.*` produced, newest first — including
   * plain logs. Before this existed the panel received them and threw them away,
   * so a game that only logged (rather than threw) looked silent.
   */
  lines: HtmlConsoleLine[];
  unsaved: boolean;
}

interface HtmlGameActions {
  upload: (file: File) => Promise<HtmlGame | null>;
  setSource: (source: string, options?: { persist?: boolean }) => void;
  rename: (name: string) => void;
  play: () => void;
  stop: () => void;
  reload: () => void;
  clear: () => void;
  download: () => void;
  noteMessage: (message: string, kind?: HtmlConsoleLine['kind']) => void;
  noteError: (message: string) => void;
  clearConsole: () => void;
}

export const useHtmlGame = create<HtmlGameState & HtmlGameActions>((set, get) => ({
  running: false,
  reloadKey: 0,
  lastMessage: null,
  errors: [],
  lines: [],
  unsaved: false,

  upload: async (file) => {
    const text = await file.text();
    const looksHtml = /^\s*(<!doctype html|<html|<head|<body|<!--)/i.test(text) || /\.html?$/i.test(file.name);
    if (!looksHtml) {
      useEditor.getState().setToast('That file is not an HTML document.', 'error');
      return null;
    }
    const id = `html_${Date.now().toString(36)}`;
    const next: HtmlGame = {
      id,
      name: file.name || 'game.html',
      source: text,
      size: file.size,
      openedAt: Date.now(),
      runs: 1,
    };
    const state = useEditor.getState();
    state.update('Add HTML game', (doc) => {
      doc.game.htmlGame = next;
    });
    // Opening the file is the whole request: upload → the game runs.
    useEditor.getState().setCenterMode('html');
    set({ running: true, reloadKey: 0, unsaved: false, errors: [], lines: [], lastMessage: null });
    state.log('info', 'html', `Opened ${next.name} (${(file.size / 1024).toFixed(0)} KB) — running it now`);
    state.setToast(`${next.name} opened — press Play again to restart`, 'success');
    return next;
  },

  setSource: (source, options = {}) => {
    const { persist = false } = options;
    const state = useEditor.getState();
    const current = state.doc.game.htmlGame;
    if (!current) return;
    state.update('Edit HTML game', (doc) => {
      if (!doc.game.htmlGame) return;
      doc.game.htmlGame.source = source;
      doc.game.htmlGame.openedAt = Date.now();
    }, persist ? undefined : 'html:edit');
    set({ unsaved: true });
  },

  rename: (name) => {
    const state = useEditor.getState();
    state.update('Rename HTML game', (doc) => {
      if (doc.game.htmlGame) doc.game.htmlGame.name = name;
    });
  },

  play: () => {
    const state = useEditor.getState();
    const game = state.doc.game.htmlGame;
    if (!game) {
      state.setToast('Upload an HTML file first.', 'info');
      state.setCenterMode('html');
      return;
    }
    state.update('Run HTML game', (doc) => {
      if (doc.game.htmlGame) {
        doc.game.htmlGame.runs += 1;
        doc.game.htmlGame.openedAt = Date.now();
      }
    });
    set((s) => ({ running: true, reloadKey: s.reloadKey + 1, errors: [], lines: [], lastMessage: null }));
    state.log('info', 'html', `Running ${game.name} (run ${game.runs + 1})`);
  },

  stop: () => set({ running: false }),

  reload: () => {
    set((s) => ({ running: true, reloadKey: s.reloadKey + 1, errors: [], lines: [], lastMessage: null }));
  },

  clear: () => {
    const state = useEditor.getState();
    state.update('Remove HTML game', (doc) => {
      delete doc.game.htmlGame;
    });
    set({ running: false, errors: [], lastMessage: null, unsaved: false });
  },

  download: () => {
    const game = useEditor.getState().doc.game.htmlGame;
    if (!game) return;
    const blob = new Blob([game.source], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = game.name.endsWith('.html') ? game.name : `${game.name}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    useEditor.getState().log('info', 'html', `Downloaded ${a.download}`);
  },

  noteMessage: (message, kind = 'info') => {
    if (!message) {
      set({ lastMessage: null });
      return;
    }
    set((s) => ({
      lastMessage: message,
      lines: [{ kind, text: message, at: Date.now() }, ...s.lines].slice(0, 120),
    }));
  },
  noteError: (message) =>
    set((s) => ({
      errors: [message, ...s.errors].slice(0, 40),
      lines: [{ kind: 'error' as const, text: message, at: Date.now() }, ...s.lines].slice(0, 120),
    })),
  clearConsole: () => set({ errors: [], lines: [], lastMessage: null }),
}));

/**
 * The game's messages are captured **at module scope**, not in the panel.
 *
 * A game posts `ready` and its first `console.log` while its document parses. If
 * the listener only existed inside the panel's `useEffect`, a mount that lost
 * that race (a tab switch, a slow first paint — the reality on a software
 * renderer) silently dropped the opening lines, and the console looked dead even
 * though the game was fine. One listener for the lifetime of the page cannot
 * lose that race.
 */
if (typeof window !== 'undefined') {
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { __nexo?: string; kind?: string; payload?: string } | null;
    if (!data || data.__nexo !== 'html-game') return;
    const store = useHtmlGame.getState();
    const text = data.payload ?? '';
    if (data.kind === 'error') store.noteError(text);
    else if (data.kind?.startsWith('console:')) {
      const level = data.kind.slice('console:'.length);
      if (level === 'error') store.noteError(text);
      else store.noteMessage(text, level === 'warn' ? 'warn' : 'info');
    } else if (data.kind === 'ready') store.noteMessage(`ready · ${text || 'untitled'}`, 'ready');
    else if (data.kind) store.noteMessage(text, 'info');
  });
}

/** The iframe document actually rendered: a console bridge is injected into `<head>`. */
export function buildRunDocument(source: string): string {
  const bridge = `<script>
(function(){
  var send = function (kind, payload) {
    try { parent.postMessage({ __nexo: 'html-game', kind: kind, payload: payload }, '*'); } catch (e) {}
  };
  ['log','warn','error'].forEach(function (level) {
    var original = console[level].bind(console);
    console[level] = function () {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) {
        var a = arguments[i];
        parts.push(a && a.message ? a.message : typeof a === 'object' ? JSON.stringify(a) : String(a));
      }
      send('console:' + level, parts.join(' '));
      original.apply(console, arguments);
    };
  });
  window.addEventListener('error', function (e) { send('error', e.message || 'script error'); });
  window.addEventListener('unhandledrejection', function (e) { send('error', 'unhandled rejection: ' + (e.reason && e.reason.message ? e.reason.message : e.reason)); });
  window.addEventListener('load', function () { send('ready', document.title || ''); });
  // A tiny public API so a game can talk back to the editor on purpose.
  window.NexoHost = { send: send };
})();
</script>`;
  if (/<head[^>]*>/i.test(source)) return source.replace(/<head[^>]*>/i, (m) => `${m}\n${bridge}`);
  if (/<html[^>]*>/i.test(source)) return source.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${bridge}</head>`);
  return `<!doctype html><html><head>${bridge}</head><body>${source}</body></html>`;
}
