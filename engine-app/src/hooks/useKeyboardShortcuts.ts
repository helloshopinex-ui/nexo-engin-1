import { useEffect } from 'react';
import { useEditor } from '../state/editorStore';
import { useAI } from '../state/aiStore';

interface ShortcutHandlers {
  onSave?: () => void;
  onExport?: () => void;
  onSettings?: () => void;
}

/**
 * Global editor shortcuts.
 *
 * Typing into inputs is respected: document-level shortcuts are skipped while a
 * field, textarea or contenteditable has focus, so scrubbing numbers never
 * triggers tool changes. Play mode also swallows editor keys except Escape.
 */
export function useKeyboardShortcuts({ onSave, onExport, onSettings }: ShortcutHandlers = {}) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      const state = useEditor.getState();

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (onSave) onSave();
        else window.dispatchEvent(new CustomEvent('nexo:request-save'));
        return;
      }
      if (mod && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        onExport?.();
        return;
      }
      if (mod && e.key.toLowerCase() === 'j') {
        // AI orchestrator panel
        e.preventDefault();
        useAI.getState().toggle();
        return;
      }
      if (mod && e.key === ',') {
        e.preventDefault();
        onSettings?.();
        return;
      }
      if (typing) return;

      if (state.isPlaying) {
        if (e.key === 'Escape') {
          state.setPlaying(false);
          state.setPaused(false);
          (window as unknown as { __nexoEngine?: { stop?: () => void } }).__nexoEngine?.stop?.();
        }
        if (e.code === 'Space') {
          e.preventDefault();
          state.setPaused(!state.isPaused);
          const engine = (window as unknown as { __nexoEngine?: { pause?: () => void } }).__nexoEngine;
          engine?.pause?.();
        }
        return;
      }

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) state.redo();
        else state.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        state.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (state.selectedIds.length) state.duplicateEntities(state.selectedIds);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'a') {
        // Quick-add palette (the viewport button opens the same panel). Checked
        // before plain Ctrl+A so the shift variant is not swallowed by select-all.
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('nexo:quick-add'));
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        state.setSelectedIds(state.doc.entities.map((x) => x.id));
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'q': state.setTool('select'); break;
        case 'w': state.setTool('move'); break;
        case 'e': state.setTool('rotate'); break;
        case 'r': state.setTool('scale'); break;
        case 't': state.setTool('terrain'); break;
        case 'f':
          if (state.primaryId) window.dispatchEvent(new CustomEvent('nexo:frame'));
          break;
        case 'g':
          state.toggleGrid();
          (window as unknown as { __nexoEngine?: { setGridVisible?: (v: boolean) => void } }).__nexoEngine?.setGridVisible?.(state.gridVisible);
          break;
        case 'x': state.setToolSpace(state.toolSpace === 'world' ? 'local' : 'world'); break;
        case 'f2': {
          const el = document.querySelector<HTMLInputElement>('#nexo-inspector input[aria-label="Object name"]');
          el?.focus();
          el?.select();
          break;
        }
        case 'delete':
        case 'backspace':
          if (state.selectedIds.length) {
            e.preventDefault();
            state.deleteEntities(state.selectedIds);
          }
          break;
        case ' ':
          e.preventDefault();
          state.setPlaying(true);
          (window as unknown as { __nexoEngine?: { play?: () => void } }).__nexoEngine?.play?.();
          break;
        case 'escape':
          state.select(null);
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onSave, onExport, onSettings]);
}
