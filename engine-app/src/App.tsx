import { useCallback, useEffect, useState } from 'react';
import { EngineProvider } from './engine/EngineProvider';
import { EditorShell } from './components/EditorShell';
import { AuthScreen } from './components/AuthScreen';
import { ProjectHub } from './components/ProjectHub';
import { SettingsModal } from './components/SettingsModal';
import { AgentAccessPanel } from './components/AgentAccessPanel';
import { AIPanel } from './components/AIPanel';
import { useAI } from './state/aiStore';
import { useSession } from './state/session';
import { useEditor } from './state/editorStore';
import { library } from './state/libraryStore';
import * as photoBus from './state/photoBus';
import { useAutosave } from './hooks/useAutosave';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useAgentHost } from './agents/installHost';
import { useShare, readShareFromLocation, decodeFragment } from './state/shareStore';
import { getModelBudgetReport } from './engine/optimise/modelBudget';
import { Icon } from './components/Icons';
import type { ProjectDocument } from './engine/types';

type Route = 'auth' | 'hub' | 'editor';

/**
 * Application root.
 *
 * Routes: authentication → project hub → editor. The engine provider only mounts
 * while editing so the hub stays light. Autosave, shortcuts and the agent host
 * are wired here because they need both the session and the document.
 */
export function App() {
  const status = useSession((s) => s.status);
  const restore = useSession((s) => s.restore);
  const workspace = useSession((s) => s.workspace);
  const logout = useSession((s) => s.logout);

  // Automation hooks: the QA suites drive the *same* store, library and photo
  // bus the UI uses. Importing the modules from a test would instantiate a
  // second copy (Vite cache-busting), which silently tests the wrong object.
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__nexoStore = useEditor;
    w.__nexoLibrary = library;
    w.__nexoPhotoBus = photoBus;
    w.__nexoShare = useShare;
    w.__nexoModelBudget = getModelBudgetReport;
  }, []);
  const [route, setRoute] = useState<Route>('hub');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const aiOpen = useAI((s) => s.open);
  const setAIOpen = useAI((s) => s.setOpen);
  const toast = useEditor((s) => s.toast);
  const clearToast = useEditor((s) => s.clearToast);

  useEffect(() => {
    void restore();
  }, [restore]);

  useEffect(() => {
    // No sign-in wall: both a real session and the guest session land in the hub.
    // Only a hard failure (no storage at all) keeps the auth screen reachable, and
    // even then it is offered, not imposed — `route` starts at 'hub'.
    if (status === 'authenticated') setRoute((r) => (r === 'auth' ? 'hub' : r));
    if (status === 'anonymous') setRoute('hub');
  }, [status]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(clearToast, toast.kind === 'error' ? 5200 : 2800);
    return () => window.clearTimeout(id);
  }, [toast, clearToast]);

  /**
   * A share link opens straight into the editor with **full edit rights**.
   *
   * `/edit/<id>#t=<token>` carries the token in the fragment, so it is never
   * logged or sent as a referrer. `#snapshot=…` is the offline fallback: the
   * whole document travelling inside the link itself, which needs no server.
   * Either way the person the link was sent to lands on the scene, not on a
   * sign-in wall — that is the point of handing the URL to an AI.
   */
  useEffect(() => {
    const link = readShareFromLocation();
    if (!link) return;
    if (link.kind === 'share') {
      void useShare.getState().openFromUrl(link.id, link.token).then((opened) => {
        if (opened) setRoute('editor');
        else useEditor.getState().setToast('That edit link has expired or the AI server is offline.', 'error');
      });
      return;
    }
    const json = decodeFragment(link.payload);
    if (!json) return;
    try {
      const parsed = JSON.parse(json) as { name?: string; entities?: Record<string, ProjectDocument['entities'][number]> };
      const state = useEditor.getState();
      const doc = state.doc;
      state.resetDocument({
        ...doc,
        name: parsed.name ?? doc.name,
        entities: parsed.entities ? Object.values(parsed.entities) : doc.entities,
      });
      state.log('info', 'share', 'Opened a scene carried inside the link (offline snapshot)');
      setRoute('editor');
    } catch {
      useEditor.getState().setToast('That snapshot link is damaged.', 'error');
    }
  }, []);

  const openProject = useCallback((doc: ProjectDocument) => {
    const state = useEditor.getState();
    state.resetDocument(doc);
    state.select(null);
    state.log('info', 'projects', `Opened ${doc.name}`);
    setRoute('editor');
  }, []);

  if (status === 'loading') {
    return (
      <div className="auth-screen" style={{ gridTemplateColumns: '1fr', placeItems: 'center' }}>
        <div className="col" style={{ alignItems: 'center', gap: 12 }}>
          <img src="/nexo-mark-white.svg" alt="" style={{ width: 40, height: 40, opacity: 0.9 }} />
          <div className="row gap-6"><span className="spinner" /> <span className="dim">Starting Nexo…</span></div>
        </div>
      </div>
    );
  }

  return (
    <>
      {route === 'auth' && <AuthScreen onContinueAsGuest={() => setRoute('hub')} />}

      {route === 'hub' && (
        <ProjectHub
          onOpen={openProject}
          onSignOut={() => { void logout(); setRoute('auth'); }}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {route === 'editor' && (
        <EngineProvider>
          <EditorRoute
            onBackToHub={() => setRoute('hub')}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenAgent={() => setAgentOpen(true)}
            onOpenAI={() => setAIOpen(true)}
          />
        </EngineProvider>
      )}

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      {agentOpen && <AgentAccessPanel workspaceId={workspace?.id} onClose={() => setAgentOpen(false)} />}
      {route === 'editor' && aiOpen && <AIPanel onClose={() => setAIOpen(false)} />}

      {toast && (
        <div className={`toast ${toast.kind}`} role="status" aria-live="polite">
          {toast.kind === 'success' ? <Icon.Check size={13} /> : toast.kind === 'error' ? <Icon.Warning size={13} /> : <Icon.Info size={13} />}
          <span>{toast.message}</span>
          <button className="icon-btn" style={{ width: 18, height: 18 }} aria-label="Dismiss" onClick={clearToast}><Icon.Close size={10} /></button>
        </div>
      )}
    </>
  );
}

/** Editor subtree — hooks that need the engine live under the provider. */
function EditorRoute({
  onBackToHub,
  onOpenSettings,
  onOpenAgent,
  onOpenAI,
}: {
  onBackToHub: () => void;
  onOpenSettings: () => void;
  onOpenAgent: () => void;
  onOpenAI: () => void;
}) {
  useAutosave();
  useKeyboardShortcuts();
  useAgentHost();
  return <EditorShell onBackToHub={onBackToHub} onOpenSettings={onOpenSettings} onOpenAgent={onOpenAgent} onOpenAI={onOpenAI} />;
}
