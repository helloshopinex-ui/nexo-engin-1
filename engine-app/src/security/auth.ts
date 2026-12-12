/**
 * Server-backed authentication.
 *
 * Every credential check happens in Supabase Auth: passwords are hashed by
 * GoTrue (bcrypt) and Google sign-in uses the real OAuth 2.0 authorisation-code
 * flow with PKCE. Nothing in this file implements password storage, and no
 * secret is ever placed in the bundle — only the public anon key.
 *
 * The editor still keeps a *local mirror* of the profile and its workspace in
 * IndexedDB so the hub, autosave and offline editing work without a round-trip;
 * the mirror is only ever written after Supabase has confirmed the identity.
 *
 * Workspace roles reduce to three server-side roles (owner / editor / viewer)
 * mapped through the `workspace_members` table (see supabase/schema.sql).
 */
import type { Session, User } from '@supabase/supabase-js';
import { getSupabase, supabaseConfig } from './supabase';
import { idbDelete, idbGet, idbPut } from '../storage/db';
import { secureToken } from '../engine/ids';
import type { UserRecord, Workspace, WorkspaceRole } from '../engine/types';

export interface AuthOutcome {
  ok: boolean;
  error?: string;
  user?: UserRecord;
  workspace?: Workspace;
  /** Raw Supabase session, needed by the cloud transport for its bearer token. */
  accessToken?: string;
}

const profileKey = (id: string) => `profile:${id}`;
const workspaceKey = (id: string) => `workspace:${id}`;

/** Maps a Supabase user onto the editor's internal user record. */
async function toUserRecord(user: User): Promise<UserRecord> {
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const displayName =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    user.email?.split('@')[0] ||
    'Studio owner';
  const existing = await idbGet<{ key: string; value: UserRecord }>('kv', profileKey(user.id));
  const record: UserRecord = {
    id: user.id,
    email: (user.email ?? '').toLowerCase(),
    displayName,
    // Credentials live in Supabase; the mirror deliberately holds no hash.
    passwordHash: '',
    salt: '',
    iterations: 0,
    createdAt: existing?.value?.createdAt ?? new Date(user.created_at).getTime(),
    workspaceIds: existing?.value?.workspaceIds ?? [],
    avatarHue: existing?.value?.avatarHue ?? hashHue(user.id),
    provider: (user.app_metadata?.provider as string | undefined) ?? 'email',
    avatarUrl:
      (typeof meta.avatar_url === 'string' && meta.avatar_url) ||
      (typeof meta.picture === 'string' && meta.picture) ||
      undefined,
    lastSignInAt: Date.now(),
  };
  await idbPut('kv', { key: profileKey(user.id), value: record });
  return record;
}

function hashHue(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return h;
}

/**
 * Deterministic local workspace used when the cloud schema is not deployed yet
 * (or the device is offline). The id derives from the user id, so projects saved
 * under it stay resolvable across reloads and devices keep their own studio.
 */
function localWorkspaceFor(user: UserRecord, reason: string): Workspace {
  const id = user.workspaceIds[0] ?? `ws_${user.id}`;
  const workspace: Workspace = {
    id,
    name: `${user.displayName}'s Studio`,
    ownerId: user.id,
    plan: 'studio',
    createdAt: user.createdAt,
    members: [{ userId: user.id, email: user.email, role: 'owner', addedAt: user.createdAt }],
  };
  // eslint-disable-next-line no-console
  console.warn(
    `[nexo] Using a local workspace (${reason}). Run supabase/schema.sql to enable cloud workspaces, sharing and server-side projects.`,
  );
  return workspace;
}

/** True when the failure means "the SQL schema has not been applied". */
function isMissingSchema(error: { code?: string; message?: string; status?: number } | null): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    error.code === 'PGRST205' ||
    error.code === 'PGRST202' ||
    error.status === 404 ||
    /could not find the table|does not exist|schema cache/i.test(msg)
  );
}

/**
 * Loads the member's workspace from Supabase; when the user has none yet
 * (first sign-in) a personal workspace is created and the member is enrolled
 * as its owner. If the schema has not been deployed, a deterministic local
 * workspace keeps the editor usable — sign-in itself always stays server-side.
 */
async function loadWorkspace(user: UserRecord, accessToken: string): Promise<Workspace> {
  const sb = getSupabase();
  const cached = await idbGet<{ key: string; value: Workspace }>('kv', workspaceKey(user.workspaceIds[0] ?? ''));

  const { data: rows, error } = await sb
    .from('workspace_members')
    .select('role, workspace:workspaces(id, name, owner_id, plan, created_at)')
    .eq('user_id', user.id);

  if (error) {
    if (isMissingSchema(error)) return localWorkspaceFor(user, 'cloud schema not deployed');
    if (cached?.value) return cached.value;
    return localWorkspaceFor(user, error.message);
  }

  type Row = { role: WorkspaceRole; workspace: { id: string; name: string; owner_id: string; plan: 'free' | 'studio'; created_at: string } | null };
  const first = (rows as unknown as Row[] | null)?.find((r) => r.workspace);

  if (!first?.workspace) {
    const { data: created, error: createError } = await sb.rpc('create_personal_workspace', {
      workspace_name: `${user.displayName}'s Studio`,
    });
    if (createError || !created) {
      if (isMissingSchema(createError)) return localWorkspaceFor(user, 'create_personal_workspace is missing');
      if (cached?.value) return cached.value;
      return localWorkspaceFor(user, createError?.message ?? 'workspace creation failed');
    }
    const ws = created as { id: string; name: string; owner_id: string; plan: 'free' | 'studio'; created_at: string };
    const workspace: Workspace = {
      id: ws.id,
      name: ws.name,
      ownerId: ws.owner_id,
      plan: ws.plan,
      createdAt: new Date(ws.created_at).getTime(),
      members: [{ userId: user.id, email: user.email, role: 'owner', addedAt: Date.now() }],
    };
    await idbPut('kv', { key: workspaceKey(workspace.id), value: workspace });
    return workspace;
  }

  const ws = first.workspace;
  const workspace: Workspace = {
    id: ws.id,
    name: ws.name,
    ownerId: ws.owner_id,
    plan: ws.plan,
    createdAt: new Date(ws.created_at).getTime(),
    members: cached?.value?.members ?? [{ userId: user.id, email: user.email, role: first.role, addedAt: Date.now() }],
  };
  await idbPut('kv', { key: workspaceKey(workspace.id), value: workspace });
  if (!user.workspaceIds.includes(workspace.id)) {
    user.workspaceIds = [workspace.id];
    await idbPut('kv', { key: profileKey(user.id), value: user });
  }
  void accessToken;
  return workspace;
}

async function outcomeFromSession(session: Session): Promise<AuthOutcome> {
  const user = await toUserRecord(session.user);
  const workspace = await loadWorkspace(user, session.access_token);
  return { ok: true, user, workspace, accessToken: session.access_token };
}

function message(error: { message?: string; status?: number } | null, fallback: string): string {
  const msg = error?.message ?? fallback;
  if (/invalid login credentials/i.test(msg)) return 'Wrong email or password.';
  if (/email not confirmed/i.test(msg)) return 'Confirm your email address first — check your inbox.';
  if (/user already registered/i.test(msg)) return 'An account with that email already exists. Sign in instead.';
  if (/provider is not enabled/i.test(msg)) return 'Google sign-in is not enabled for this Supabase project yet.';
  if (/over_email_send_rate_limit|email rate limit/i.test(msg)) {
    return "The auth server's sign-up email limit is reached. Confirm the account in the Supabase dashboard, or configure a custom SMTP server.";
  }
  if (/rate limit|too many/i.test(msg)) return 'Too many attempts. Wait a minute and try again.';
  return msg;
}

export async function signInWithPassword(email: string, password: string): Promise<AuthOutcome> {
  try {
    const sb = getSupabase();
    const { data, error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    if (error) return { ok: false, error: message(error, 'Sign-in failed.') };
    if (!data.session) return { ok: false, error: 'Sign-in did not return a session. Confirm your email first.' };
    return await outcomeFromSession(data.session);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function signUpWithPassword(
  email: string,
  password: string,
  displayName: string,
): Promise<AuthOutcome> {
  if (password.length < 8) return { ok: false, error: 'Password must be at least 8 characters.' };
  try {
    const sb = getSupabase();
    const { data, error } = await sb.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: {
        data: { full_name: displayName.trim() || email.split('@')[0] },
        emailRedirectTo: supabaseConfig.redirectTo,
      },
    });
    if (error) return { ok: false, error: message(error, 'Could not create the account.') };
    if (!data.session) {
      // Email confirmation is enabled for this project.
      return {
        ok: false,
        error: 'Account created. Check your inbox for the confirmation link, then sign in.',
      };
    }
    return await outcomeFromSession(data.session);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Starts the real Google OAuth flow (full-page redirect with PKCE). */
export async function signInWithGoogle(): Promise<AuthOutcome> {
  try {
    const sb = getSupabase();
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: supabaseConfig.redirectTo,
        queryParams: { access_type: 'offline', prompt: 'select_account' },
      },
    });
    if (error) return { ok: false, error: message(error, 'Could not start Google sign-in.') };
    // The browser is navigating away; the session is picked up on return.
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Completes a redirect-based sign-in (Google or the email confirmation link) and
 * returns the restored session. Safe to call on every boot: with no auth params
 * in the URL it simply reads the persisted session.
 */
export async function restoreSession(): Promise<AuthOutcome | null> {
  if (!supabaseConfig.configured) return null;
  try {
    const sb = getSupabase();
    const { data, error } = await sb.auth.getSession();
    if (error) return { ok: false, error: message(error, 'Could not restore the session.') };
    if (!data.session) return null;
    return await outcomeFromSession(data.session);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Reads (and clears) an OAuth error returned in the URL fragment/query. */
export function consumeAuthRedirectError(): string | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const desc = url.searchParams.get('error_description') ?? url.hash.match(/error_description=([^&]+)/)?.[1];
  if (!desc) return null;
  url.searchParams.delete('error');
  url.searchParams.delete('error_description');
  window.history.replaceState({}, '', url.pathname);
  return decodeURIComponent(desc.replace(/\+/g, ' '));
}

export async function signOut(): Promise<void> {
  try {
    if (supabaseConfig.configured) await getSupabase().auth.signOut();
  } catch {
    /* signing out locally must always succeed */
  }
  if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('nexo.session');
}

export async function updateProfile(
  userId: string,
  patch: Partial<Pick<UserRecord, 'displayName' | 'avatarHue'>>,
): Promise<UserRecord | null> {
  const record = await idbGet<{ key: string; value: UserRecord }>('kv', profileKey(userId));
  if (!record?.value) return null;
  const updated = { ...record.value, ...patch };
  await idbPut('kv', { key: profileKey(userId), value: updated });
  if (patch.displayName && supabaseConfig.configured) {
    await getSupabase().auth.updateUser({ data: { full_name: patch.displayName } });
  }
  return updated;
}

/** Passwordless email link (magic link) — same server, no extra setup. */
export async function sendMagicLink(email: string): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: { emailRedirectTo: supabaseConfig.redirectTo },
    });
    if (error) return { ok: false, error: message(error, 'Could not send the link.') };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function sendPasswordReset(email: string): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim().toLowerCase(), {
      redirectTo: supabaseConfig.redirectTo,
    });
    if (error) return { ok: false, error: message(error, 'Could not send the reset email.') };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function changePassword(newPassword: string): Promise<AuthOutcome> {
  if (newPassword.length < 8) return { ok: false, error: 'Password must be at least 8 characters.' };
  try {
    const { error } = await getSupabase().auth.updateUser({ password: newPassword });
    if (error) return { ok: false, error: message(error, 'Could not change the password.') };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function passwordStrength(password: string): { score: number; label: string } {
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
  if (/\d/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;
  const labels = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong', 'Excellent'];
  return { score, label: labels[Math.min(labels.length - 1, score)] };
}

// --- workspace permissions (unchanged, now sourced from server rows) --------

export type Capability =
  | 'project:read'
  | 'project:write'
  | 'project:delete'
  | 'project:share'
  | 'assets:write'
  | 'build:run'
  | 'members:manage'
  | 'agents:manage';

const ROLE_CAPABILITIES: Record<WorkspaceRole, Capability[]> = {
  owner: [
    'project:read', 'project:write', 'project:delete', 'project:share',
    'assets:write', 'build:run', 'members:manage', 'agents:manage',
  ],
  editor: ['project:read', 'project:write', 'assets:write', 'build:run'],
  viewer: ['project:read'],
  agent: ['project:read', 'project:write'],
};

export function can(role: WorkspaceRole | null | undefined, capability: Capability): boolean {
  if (!role) return false;
  return ROLE_CAPABILITIES[role]?.includes(capability) ?? false;
}

export function capabilitiesFor(role: WorkspaceRole): Capability[] {
  return [...ROLE_CAPABILITIES[role]];
}

export function capabilitiesSummary(role: WorkspaceRole): string {
  const caps = ROLE_CAPABILITIES[role];
  if (!caps.includes('project:write')) return 'read-only';
  if (caps.includes('members:manage')) return 'owner: full access incl. members and agents';
  if (caps.includes('build:run')) return 'editor: scene writes, assets and builds';
  return 'agent: scoped scene writes';
}

export async function inviteMember(
  workspaceId: string,
  email: string,
  role: WorkspaceRole,
): Promise<{ ok: boolean; error?: string }> {
  if (role === 'owner') return { ok: false, error: 'Only one owner is allowed per workspace.' };
  const normalised = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalised)) return { ok: false, error: 'Enter a valid email address.' };
  try {
    const { error } = await getSupabase().rpc('invite_member', { ws: workspaceId, member_email: normalised, member_role: role });
    if (error) return { ok: false, error: error.message };
    const record = await idbGet<{ key: string; value: Workspace }>('kv', workspaceKey(workspaceId));
    if (record?.value) {
      record.value.members = record.value.members.filter((m) => m.email !== normalised);
      record.value.members.push({ userId: `inv_${secureToken(6)}`, email: normalised, role, addedAt: Date.now() });
      await idbPut('kv', { key: workspaceKey(workspaceId), value: record.value });
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function removeMember(workspaceId: string, email: string): Promise<void> {
  const normalised = email.trim().toLowerCase();
  try {
    if (supabaseConfig.configured) {
      await getSupabase().rpc('remove_member', { ws: workspaceId, member_email: normalised });
    }
  } catch {
    /* local mirror is still updated below */
  }
  const record = await idbGet<{ key: string; value: Workspace }>('kv', workspaceKey(workspaceId));
  if (!record?.value) return;
  record.value.members = record.value.members.filter((m) => m.email !== normalised || m.role === 'owner');
  await idbPut('kv', { key: workspaceKey(workspaceId), value: record.value });
}

export async function getWorkspace(workspaceId: string): Promise<Workspace | null> {
  const record = await idbGet<{ key: string; value: Workspace }>('kv', workspaceKey(workspaceId));
  return record?.value ?? null;
}

export async function saveWorkspace(workspace: Workspace): Promise<void> {
  await idbPut('kv', { key: workspaceKey(workspace.id), value: workspace });
}

/** Hard-delete the local mirror on sign-out (server session ends separately). */
export async function clearLocalSession(): Promise<void> {
  const keys = ['nexo.session'];
  for (const k of keys) if (typeof localStorage !== 'undefined') localStorage.removeItem(k);
  await idbDelete('kv', 'nexo.session');
}
