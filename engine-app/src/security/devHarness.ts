/**
 * Development-only QA harness.
 *
 * The product always authenticates against Supabase. Automated suites, however,
 * have to reach the editor without a live auth backend and without a real Google
 * account, so a *development* build exposes a single hook that mints an in-memory
 * session for the local mirrors.
 *
 * Guardrails:
 *   - only installed when `import.meta.env.DEV` is true, so the code is removed
 *     from production bundles;
 *   - it does not touch `useSession.login`/`register`, the auth UI never offers
 *     it, and no password or Supabase token is created;
 *   - the session is not persisted, so a reload returns to the sign-in screen.
 *
 * `qa/lib.mjs` prefers this hook and falls back to the real form when the build
 * is configured with Supabase credentials.
 */
import { idbPut } from '../storage/db';
import type { UserRecord, Workspace } from '../engine/types';

export const DEV_SESSION_FLAG = '__nexoDevSignIn';

export interface DevSession {
  user: UserRecord;
  workspace: Workspace;
}

export function createDevSession(email = 'qa@nexo.test', displayName = 'QA Studio'): DevSession {
  const id = `usr_dev_${email.replace(/[^a-z0-9]/gi, '').slice(0, 10)}`;
  const workspaceId = `ws_${id}`;
  const now = Date.now();
  const user: UserRecord = {
    id,
    email,
    displayName,
    passwordHash: '',
    salt: '',
    iterations: 0,
    createdAt: now,
    workspaceIds: [workspaceId],
    avatarHue: 212,
    provider: 'dev-harness',
    lastSignInAt: now,
  };
  const workspace: Workspace = {
    id: workspaceId,
    name: `${displayName}'s Studio`,
    ownerId: id,
    plan: 'studio',
    createdAt: now,
    members: [{ userId: id, email, role: 'owner', addedAt: now }],
  };
  return { user, workspace };
}

/** Installs `window.__nexoDevSignIn` in development builds only. */
export function installDevHarness(setSession: (session: DevSession) => void): void {
  const target = window as unknown as Record<string, unknown>;
  target[DEV_SESSION_FLAG] = async (email?: string, displayName?: string) => {
    const session = createDevSession(email, displayName);
    await idbPut('kv', { key: `profile:${session.user.id}`, value: session.user });
    await idbPut('kv', { key: `workspace:${session.workspace.id}`, value: session.workspace });
    setSession(session);
    return { ok: true, user: session.user.email, workspace: session.workspace.name };
  };
}
