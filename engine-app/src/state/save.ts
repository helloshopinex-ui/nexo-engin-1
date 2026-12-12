import { useEditor } from './editorStore';
import { useSession } from './session';
import { LocalProjectStore } from '../storage/projectStore';
import { cloud } from '../cloud/cloudClient';

let inFlight: Promise<boolean> | null = null;

/**
 * Persists the current document.
 *
 * Order matters: local first (IndexedDB via the workspace project store), then
 * the cloud mirror when the user has configured a backend. A failed cloud write
 * never loses local data — it is reported as a warning and retried by the next
 * autosave.
 */
export async function saveCurrentProject(options: { forceVersion?: boolean; reason?: string } = {}): Promise<boolean> {
  if (inFlight) return inFlight;
  const state = useEditor.getState();
  const { workspace, user } = useSession.getState();
  if (!workspace || !user) {
    state.setSaveStatus('error');
    state.log('error', 'storage', 'Cannot save: no signed-in workspace.');
    return false;
  }

  const doc = state.doc;
  const run = (async () => {
    state.setSaveStatus('saving');
    try {
      const engine = (window as unknown as { __nexoEngine?: { screenshot?: (w?: number, h?: number) => string | null } }).__nexoEngine;
      let thumbnail: string | undefined;
      try {
        thumbnail = engine?.screenshot?.(320, 180) ?? undefined;
      } catch {
        thumbnail = undefined;
      }

      const store = new LocalProjectStore(workspace.id, user.id);
      doc.updatedAt = Date.now();
      const summary = await store.save(doc, {
        thumbnail,
        forceVersion: options.forceVersion,
        label: options.reason ?? 'Autosave',
      });

      cloud.saveProject(doc, summary).catch((err) => {
        useEditor.getState().log('warn', 'cloud', `Cloud mirror skipped: ${(err as Error).message}`);
      });

      state.setSaveStatus('saved');
      state.setAutosaveAt(Date.now());
      return true;
    } catch (err) {
      state.setSaveStatus('error');
      const message = err instanceof Error ? err.message : String(err);
      state.log('error', 'storage', `Save failed: ${message}`);
      state.setToast(`Save failed: ${message}`, 'error');
      return false;
    } finally {
      inFlight = null;
    }
  })();

  inFlight = run;
  return run;
}
