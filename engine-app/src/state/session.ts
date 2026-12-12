import { create } from 'zustand';
import {
  consumeAuthRedirectError,
  restoreSession,
  signInWithGoogle,
  signInWithPassword,
  signOut,
  signUpWithPassword,
  type AuthOutcome,
} from '../security/auth';
import { getSupabase, supabaseConfig } from '../security/supabase';
import {
  clearLocalSession,
  restoreLocalSession,
  signInLocal,
  signUpLocal,
  type LocalAuthResult,
  isGuestUser,
  ensureGuestSession,
} from '../security/localAuth';
import { cloud } from '../cloud/cloudClient';
import { installDevHarness, type DevSession } from '../security/devHarness';
import type { UserRecord, Workspace } from '../engine/types';

interface SessionState {
  status: 'loading' | 'anonymous' | 'authenticated';
  user: UserRecord | null;
  workspace: Workspace | null;
  /** Supabase session token, forwarded to the cloud transport. */
  accessToken: string | null;
  error: string | null;
  configured: boolean;
  /** Which backend the current session came from — surfaced in Settings/UI. */
  authMode: 'supabase' | 'local' | null;
  /** True for the zero-friction local session (no sign-up, no sign-in). */
  isGuest: boolean;
  /** True while a Google redirect is in flight (keeps the button spinning). */
  redirecting: boolean;
  restore: () => Promise<void>;
  login: (email: string, password: string) => Promise<boolean>;
  register: (email: string, password: string, name: string) => Promise<boolean>;
  loginLocal: (email: string, password: string) => Promise<boolean>;
  registerLocal: (email: string, password: string, name: string, workspace: string) => Promise<boolean>;
  loginWithGoogle: () => Promise<boolean>;
  logout: () => Promise<void>;
  setWorkspace: (w: Workspace) => void;
  refreshWorkspace: () => Promise<void>;
  clearError: () => void;
}

function applyOutcome(set: (patch: Partial<SessionState>) => void, outcome: AuthOutcome): boolean {
  if (!outcome.ok || !outcome.user || !outcome.workspace) {
    set({ error: outcome.error ?? 'Sign-in failed.' });
    return false;
  }
  if (outcome.accessToken) cloud.setToken(outcome.accessToken);
  set({
    status: 'authenticated',
    user: outcome.user,
    workspace: outcome.workspace,
    accessToken: outcome.accessToken ?? null,
    authMode: 'supabase',
    error: null,
    redirecting: false,
  });
  return true;
}

function applyLocal(
  set: (patch: Partial<SessionState>) => void,
  outcome: LocalAuthResult,
): boolean {
  if (!outcome.ok || !outcome.user || !outcome.workspace) {
    set({ error: outcome.error ?? 'Sign-in failed.' });
    return false;
  }
  set({
    status: 'authenticated',
    user: outcome.user,
    workspace: outcome.workspace,
    accessToken: null,
    authMode: 'local',
    error: null,
    redirecting: false,
  });
  return true;
}

export const useSession = create<SessionState>((set, get) => ({
  status: 'loading',
  user: null,
  workspace: null,
  accessToken: null,
  error: null,
  configured: supabaseConfig.configured,
  authMode: null,
  redirecting: false,
  isGuest: false,

  /**
   * Boots straight into the Studio.
   *
   * There is no sign-in wall: the app restores whatever session exists, and if
   * there is none it creates (or reuses) a device-local guest account and carries
   * on. Signing in to a named account is still possible from Settings, and the
   * Supabase path is still used when a real session is present — this only removes
   * the *gate*, not the accounts.
   */
  restore: async () => {
    const redirectError = consumeAuthRedirectError();
    if (redirectError) set({ error: redirectError });
    const guest = await ensureGuestSession();
    if (guest.ok) {
      applyLocal(set, guest);
      set({ isGuest: isGuestUser(guest.user) });
      if (!supabaseConfig.configured) return;
      // A real Supabase session, if one exists, wins over the guest identity.
      try {
        const restored = await restoreSession();
        if (restored?.ok && restored.user && restored.workspace) {
          applyOutcome(set, restored);
          set({ isGuest: false });
        }
      } catch {
        // Guest session stays in place; nothing to report.
      }
      return;
    }
    // Last resort: the device cannot store anything (private mode, no IndexedDB).
    set({ status: 'anonymous', isGuest: false, error: guest.error ?? null });
  },

  login: async (email, password) => {
    set({ error: null });
    return applyOutcome(set, await signInWithPassword(email, password));
  },

  register: async (email, password, name) => {
    set({ error: null });
    return applyOutcome(set, await signUpWithPassword(email, password, name));
  },

  loginLocal: async (email, password) => {
    set({ error: null });
    return applyLocal(set, await signInLocal(email, password));
  },

  registerLocal: async (email, password, name, workspace) => {
    set({ error: null });
    return applyLocal(set, await signUpLocal(email, password, name, workspace));
  },

  loginWithGoogle: async () => {
    set({ error: null, redirecting: true });
    const outcome = await signInWithGoogle();
    if (!outcome.ok) {
      set({ redirecting: false, error: outcome.error ?? 'Could not start Google sign-in.' });
      return false;
    }
    // A successful call navigates the page to Google; nothing else to do here.
    return true;
  },

  logout: async () => {
    await signOut();
    clearLocalSession();
    cloud.setToken(null);
    set({ status: 'anonymous', user: null, workspace: null, accessToken: null, authMode: null });
  },

  setWorkspace: (w) => set({ workspace: w }),
  refreshWorkspace: async () => {
    const { workspace } = get();
    if (!workspace) return;
    const { getWorkspace } = await import('../security/auth');
    const fresh = await getWorkspace(workspace.id);
    if (fresh) set({ workspace: fresh });
  },
  clearError: () => set({ error: null }),
}));

/**
 * Development builds only: lets the automated suites reach the editor without a
 * live Supabase project (see security/devHarness.ts). No-op in production.
 */
if (import.meta.env.DEV) {
  const adopt = (session: DevSession) =>
    useSession.setState({
      status: 'authenticated',
      user: session.user,
      workspace: session.workspace,
      accessToken: null,
      error: null,
    });
  installDevHarness(adopt);
}
