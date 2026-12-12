import { useEffect, useRef } from 'react';
import { useEditor } from '../state/editorStore';
import { saveCurrentProject } from '../state/save';

const DEBOUNCE_MS = 1600;
const SNAPSHOT_EVERY_MS = 5 * 60 * 1000;

/**
 * Autosave.
 *
 * Reacts to document changes with a debounce, writes a forced version snapshot
 * every five minutes, saves when the tab is hidden, and listens for the
 * `nexo:request-save` event (Ctrl+S, the toolbar, console `save`, agents).
 * Play mode does not autosave — the runtime mutates transforms and we do not want
 * gameplay state in the editor document.
 */
export function useAutosave() {
  const timer = useRef<number | null>(null);
  const lastSnapshot = useRef(Date.now());

  useEffect(() => {
    const unsubscribe = useEditor.subscribe((state, prev) => {
      if (state.doc === prev.doc) return;
      if (state.isPlaying) return;
      if (state.saveStatus === 'unsaved') return;

      state.setSaveStatus('unsaved');
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        const forceVersion = Date.now() - lastSnapshot.current > SNAPSHOT_EVERY_MS;
        if (forceVersion) lastSnapshot.current = Date.now();
        void saveCurrentProject({ forceVersion, reason: forceVersion ? 'Snapshot' : 'Autosave' });
      }, DEBOUNCE_MS);
    });
    return () => {
      unsubscribe();
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    const onRequest = () => {
      const state = useEditor.getState();
      void saveCurrentProject({ forceVersion: true, reason: 'Manual save' }).then((ok) => {
        if (ok) state.setToast('Project saved', 'success');
      });
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden' && useEditor.getState().saveStatus !== 'saved') {
        void saveCurrentProject({ reason: 'Tab hidden' });
      }
    };
    window.addEventListener('nexo:request-save', onRequest);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onHide);
    return () => {
      window.removeEventListener('nexo:request-save', onRequest);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onHide);
    };
  }, []);
}

/** Exposed for the command palette / console: force a version snapshot now. */
export function createSnapshot(label = 'Manual snapshot') {
  return saveCurrentProject({ forceVersion: true, reason: label });
}
