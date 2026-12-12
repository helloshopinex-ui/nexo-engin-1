/**
 * Device-local accounts — no server, no network.
 *
 * This is the "works on this device only" mode: credentials are derived in the
 * browser with PBKDF2-SHA256 (210 000 iterations, per-user salt) and only the
 * hash + salt reach IndexedDB. It is intentionally **separate** from the
 * Supabase path in `auth.ts`; nothing here touches the network, and the UI always
 * labels these accounts as local.
 *
 * Trade-offs (also shown in the UI):
 *   - the account exists only in this browser profile; clearing site data or
 *     using another device means it is gone;
 *   - it is not a substitute for server auth on a shared machine.
 *
 * Local accounts and Supabase accounts can coexist: the sign-in screen offers
 * Google / Supabase email first, and this device-local section underneath.
 */
import { secureToken } from '../engine/ids';
import { idbDelete, idbGet, idbGetAll, idbPut } from '../storage/db';
import type { UserRecord, Workspace } from '../engine/types';

const ITERATIONS = 210_000;
const LOCAL_TTL_MS = 1000 * 60 * 60 * 24 * 30;

export const LOCAL_SCHEME = 'local';

/** Identity of the zero-friction guest account (no sign-up, no password shown). */
export const GUEST_EMAIL = 'guest@local.nexo';

export interface LocalAuthResult {
  ok: boolean;
  error?: string;
  user?: UserRecord;
  workspace?: Workspace;
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(str: string): Uint8Array {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    // Insecure context fallback: still avoids storing the raw password.
    let h = 0x811c9dc5;
    const combined = password + toB64(salt);
    for (let i = 0; i < combined.length; i++) {
      h ^= combined.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `fnv:${(h >>> 0).toString(16)}`;
  }
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
    key,
    256,
  );
  return toB64(new Uint8Array(bits));
}

const userKey = (id: string) => `user:${id}`;
const workspaceKey = (id: string) => `workspace:${id}`;

async function readLocalUsers(): Promise<UserRecord[]> {
  const all = await idbGetAll<{ key: string; value?: UserRecord }>('kv');
  return all
    .filter((entry) => entry.key?.startsWith('user:') && entry.value?.provider === 'local')
    .map((entry) => entry.value as UserRecord);
}

async function writeUser(user: UserRecord): Promise<void> {
  await idbPut('kv', { key: userKey(user.id), value: user });
}

async function ensureLocalWorkspace(user: UserRecord, workspaceName: string): Promise<Workspace> {
  const existing = await idbGet<{ key: string; value: Workspace }>('kv', workspaceKey(user.workspaceIds[0] ?? ''));
  if (existing?.value) return existing.value;
  const workspace: Workspace = {
    id: user.workspaceIds[0] ?? `ws_${user.id}`,
    name: workspaceName.trim() || `${user.displayName}'s Studio`,
    ownerId: user.id,
    plan: 'studio',
    createdAt: Date.now(),
    members: [{ userId: user.id, email: user.email, role: 'owner', addedAt: Date.now() }],
  };
  await idbPut('kv', { key: workspaceKey(workspace.id), value: workspace });
  if (!user.workspaceIds.length) {
    user.workspaceIds = [workspace.id];
    await writeUser(user);
  }
  return workspace;
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function signUpLocal(
  email: string,
  password: string,
  displayName: string,
  workspaceName: string,
): Promise<LocalAuthResult> {
  const normalised = normaliseEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalised)) return { ok: false, error: 'Enter a valid email address.' };
  if (password.length < 8) return { ok: false, error: 'Password must be at least 8 characters.' };

  const users = await readLocalUsers();
  if (users.some((u) => u.email === normalised)) {
    return { ok: false, error: 'A local account with that email already exists on this device.' };
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const passwordHash = await derive(password, salt, ITERATIONS);
  const id = `usr_local_${normalised.split('@')[0].replace(/[^a-z0-9]/g, '').slice(0, 10)}_${Math.floor(Math.random() * 9000 + 1000)}`;
  const user: UserRecord = {
    id,
    email: normalised,
    displayName: displayName.trim() || normalised.split('@')[0],
    passwordHash,
    salt: toB64(salt),
    iterations: ITERATIONS,
    createdAt: Date.now(),
    workspaceIds: [`ws_${id}`],
    avatarHue: Math.floor(Math.random() * 360),
    provider: 'local',
    lastSignInAt: Date.now(),
  };
  await writeUser(user);
  const workspace = await ensureLocalWorkspace(user, workspaceName || `${user.displayName}'s Studio`);
  await storeLocalSession(user.id);
  return { ok: true, user, workspace };
}

/**
 * Instant guest session — no sign-up, no sign-in, no network.
 *
 * The request was blunt: *"no login or sign up"*. Rather than bolt a special case
 * onto every store, this creates (once) a real device-local account with a random
 * credential that is never shown and never used again, and then behaves exactly
 * like any other local session. Everything downstream — workspaces, projects,
 * IndexedDB, export, sharing — therefore keeps working unchanged, and the user can
 * still attach a named account later from Settings without losing their work.
 */
export async function ensureGuestSession(): Promise<LocalAuthResult> {
  const existing = await restoreLocalSession();
  if (existing?.ok) {
    const user = existing.user!;
    if (user.provider !== 'local') return existing;
  }
  try {
    const users = await readLocalUsers();
    // Reuse the guest account if this device already made one.
    const guest = users.find((u) => u.email === GUEST_EMAIL);
    if (guest) {
      guest.lastSignInAt = Date.now();
      await writeUser(guest);
      const workspace = await ensureLocalWorkspace(guest, guest.displayName + "'s Studio");
      await storeLocalSession(guest.id);
      return { ok: true, user: guest, workspace };
    }

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const passwordHash = await derive(secureToken(24), salt, ITERATIONS);
    const id = `usr_guest_${Math.floor(Math.random() * 900000 + 100000)}`;
    const user: UserRecord = {
      id,
      email: GUEST_EMAIL,
      displayName: 'Local Studio',
      passwordHash,
      salt: toB64(salt),
      iterations: ITERATIONS,
      createdAt: Date.now(),
      workspaceIds: [`ws_${id}`],
      avatarHue: 205,
      provider: 'local',
      lastSignInAt: Date.now(),
    };
    await writeUser(user);
    const workspace = await ensureLocalWorkspace(user, 'My Studio');
    await storeLocalSession(user.id);
    return { ok: true, user, workspace };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** True when the current local session is the nameless guest account. */
export function isGuestUser(user: UserRecord | null | undefined): boolean {
  return Boolean(user && user.provider === 'local' && user.email === GUEST_EMAIL);
}

export async function signInLocal(email: string, password: string): Promise<LocalAuthResult> {
  const normalised = normaliseEmail(email);
  const users = await readLocalUsers();
  const user = users.find((u) => u.email === normalised);
  if (!user) return { ok: false, error: 'No local account found for that email on this device.' };
  const hash = await derive(password, fromB64(user.salt), user.iterations || ITERATIONS);
  if (hash !== user.passwordHash) return { ok: false, error: 'Wrong password.' };
  user.lastSignInAt = Date.now();
  await writeUser(user);
  const workspace = await ensureLocalWorkspace(user, `${user.displayName}'s Studio`);
  await storeLocalSession(user.id);
  return { ok: true, user, workspace };
}

/** Resolves a persisted local session (survives reloads, unlike the dev harness). */
export async function restoreLocalSession(): Promise<LocalAuthResult | null> {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem('nexo.local-session');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { userId: string; expiresAt: number };
    if (!parsed.userId || parsed.expiresAt < Date.now()) {
      localStorage.removeItem('nexo.local-session');
      return null;
    }
    const record = await idbGet<{ key: string; value: UserRecord }>('kv', userKey(parsed.userId));
    if (!record?.value || record.value.provider !== 'local') return null;
    const workspace = await ensureLocalWorkspace(record.value, `${record.value.displayName}'s Studio`);
    return { ok: true, user: record.value, workspace };
  } catch {
    return null;
  }
}

async function storeLocalSession(userId: string): Promise<void> {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(
    'nexo.local-session',
    JSON.stringify({ userId, token: secureToken(16), expiresAt: Date.now() + LOCAL_TTL_MS }),
  );
}

export function clearLocalSession(): void {
  if (typeof localStorage !== 'undefined') localStorage.removeItem('nexo.local-session');
}

/** True when at least one device-local account exists (used for hints in the UI). */
export async function hasLocalAccounts(): Promise<boolean> {
  try {
    return (await readLocalUsers()).length > 0;
  } catch {
    return false;
  }
}

export async function deleteLocalAccount(userId: string): Promise<void> {
  const record = await idbGet<{ key: string; value: UserRecord }>('kv', userKey(userId));
  if (record?.value?.provider !== 'local') return;
  await idbDelete('kv', userKey(userId));
  clearLocalSession();
}
