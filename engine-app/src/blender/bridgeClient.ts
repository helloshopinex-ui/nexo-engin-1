/**
 * Browser client for the NEXO Local Bridge.
 *
 * Two transports, on purpose:
 *
 *   · Same-origin `/api/bridge/*` — when the dev server proxies the bridge (the
 *     normal desktop setup). The token never crosses a CORS boundary.
 *   · Direct `http://127.0.0.1:8787` — when the bridge is run standalone for a
 *     remote/agent workflow. It is still loopback-only; the browser is on the
 *     same machine as Blender in that case.
 *
 * There is deliberately **no** "the bridge is remote" mode here. A bridge that
 * accepts commands from anywhere is an unauthenticated Blender control port on the
 * internet; for remote work the documented path is the Studio share link, not this.
 */

const DEFAULT_PORT = 8787;

export interface BridgeEndpoint {
  base: string;
  /** Where the token is stored per endpoint, so two bridges do not cross tokens. */
  key: string;
}

export interface BridgeStatus {
  bridge: { version: string; protocol: number; uptimeMs: number; port: number };
  blender:
    | { connected: false }
    | {
        connected: true;
        since: number;
        lastSeenMsAgo: number;
        version: string | null;
        addonVersion: string | null;
        pythonVersion: string | null;
        capabilities: Record<string, unknown>;
        platform: string | null;
      };
  stats: { dispatched: number; succeeded: number; failed: number; denied: number };
  sessions: number;
  pendingApprovals: number;
  dataDir: string;
}

export interface BridgeAsset {
  kind: 'exports' | 'renders';
  fileName: string;
  size: number;
  modifiedAt: number;
  url: string;
}

export interface BridgeCallResult<T = Record<string, unknown>> {
  ok: boolean;
  command?: string;
  result?: T;
  asset?: BridgeAsset;
  durationMs?: number;
  error?: string;
  code?: string;
  approvalId?: string;
  expiresAt?: number;
  problems?: string[];
}

const TOKEN_PREFIX = 'nexo.bridge.token.';

/** Candidate branches, most specific first. */
export function endpoints(): BridgeEndpoint[] {
  const list: BridgeEndpoint[] = [{ base: '/api/bridge', key: 'same-origin' }];
  if (typeof window !== 'undefined') {
    const url = new URL(window.location.href);
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    // Only offer the direct port when the Studio itself is on loopback.
    if (['localhost', '127.0.0.1'].includes(url.hostname) && port !== String(DEFAULT_PORT)) {
      // Note the path prefix: every bridge route lives under /api/bridge, so the
      // direct base must carry it too. (Without it the probe lands on "/status",
      // which is not a route and comes back 401 — a misleading "bridge down".)
      list.push({ base: `http://127.0.0.1:${DEFAULT_PORT}/api/bridge`, key: `direct-${DEFAULT_PORT}` });
    }
  }
  return list;
}

export function readToken(key: string): string | null {
  try {
    return localStorage.getItem(TOKEN_PREFIX + key);
  } catch {
    return null;
  }
}

export function writeToken(key: string, token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_PREFIX + key, token);
    else localStorage.removeItem(TOKEN_PREFIX + key);
  } catch {
    /* private mode: the session simply does not persist */
  }
}

async function request<T>(
  endpoint: BridgeEndpoint,
  path: string,
  init: RequestInit = {},
  timeoutMs = 600000,
): Promise<{ status: number; body: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const token = readToken(endpoint.key);
  try {
    const response = await fetch(`${endpoint.base}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
    const body = (await response.json().catch(() => ({}))) as T;
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Finds a bridge that answers — the proxy first, then the direct port.
 *
 * The timeout is deliberately generous (12 s) and the whole scan is attempted
 * twice. A cold dev server plus a busy machine can take seconds to answer the very
 * first request, and a single short attempt made the panel report "Bridge not
 * running" for a bridge that was healthy — a false negative is just as dishonest
 * as a false success.
 */
export async function probeBridge(): Promise<{ endpoint: BridgeEndpoint; status: BridgeStatus } | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    for (const endpoint of endpoints()) {
      try {
        const { status, body } = await request<BridgeStatus>(endpoint, '/status', { method: 'GET' }, 12000);
        if (status === 200 && body?.bridge) return { endpoint, status: body };
      } catch {
        // not this endpoint — try the next
      }
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return null;
}

/** Asks a connected Blender for a pairing code to show in the Studio. */
export async function requestPairingCode(endpoint: BridgeEndpoint): Promise<{ code: string; expiresAt: number }> {
  const { status, body } = await request<{ code?: string; expiresAt?: number; error?: string }>(
    endpoint,
    '/pairing',
    { method: 'POST', body: '{}' },
    10000,
  );
  if (status !== 200 || !body.code) throw new Error(body.error ?? 'The bridge did not return a pairing code.');
  return { code: body.code, expiresAt: body.expiresAt ?? Date.now() + 90000 };
}

/** Exchanges a pairing code for a session token bound to one project. */
export async function pair(endpoint: BridgeEndpoint, code: string, projectId: string | null): Promise<{
  token: string;
  expiresAt: number;
}> {
  const { status, body } = await request<{ token?: string; expiresAt?: number; error?: string }>(
    endpoint,
    '/pair',
    { method: 'POST', body: JSON.stringify({ code, projectId, origin: window.location.origin }) },
    15000,
  );
  if (status !== 200 || !body.token) throw new Error(body.error ?? 'Pairing was refused.');
  writeToken(endpoint.key, body.token);
  return { token: body.token, expiresAt: body.expiresAt ?? 0 };
}

export async function statusOf(endpoint: BridgeEndpoint): Promise<BridgeStatus | null> {
  try {
    const { status, body } = await request<BridgeStatus>(endpoint, '/status', { method: 'GET' }, 6000);
    return status === 200 ? body : null;
  } catch {
    return null;
  }
}

export async function call<T = Record<string, unknown>>(
  endpoint: BridgeEndpoint,
  command: string,
  args: Record<string, unknown> = {},
  options: { approvalId?: string; reason?: string } = {},
): Promise<{ status: number; body: BridgeCallResult<T> }> {
  return request<BridgeCallResult<T>>(
    endpoint,
    '/call',
    { method: 'POST', body: JSON.stringify({ command, args, ...options }) },
    // Renders are slow on a software GPU; the bridge itself bounds this per
    // command, we only need to not give up earlier than it does.
    900000,
  );
}

export async function decideApproval(
  endpoint: BridgeEndpoint,
  id: string,
  approve: boolean,
  decidedBy = 'studio',
): Promise<{ ok: boolean; approved?: boolean; error?: string }> {
  const { body } = await request<{ ok: boolean; approved?: boolean; error?: string }>(
    endpoint,
    '/approvals/decide',
    { method: 'POST', body: JSON.stringify({ id, approve, decidedBy }) },
    10000,
  );
  return body;
}

export async function listAssets(endpoint: BridgeEndpoint, limit = 40): Promise<BridgeAsset[]> {
  try {
    const { body } = await request<{ assets: BridgeAsset[] }>(endpoint, `/assets?limit=${limit}`, { method: 'GET' }, 10000);
    return body.assets ?? [];
  } catch {
    return [];
  }
}

export async function history(endpoint: BridgeEndpoint, limit = 40): Promise<Record<string, unknown>[]> {
  try {
    const { body } = await request<{ entries: Record<string, unknown>[] }>(
      endpoint,
      `/history?limit=${limit}`,
      { method: 'GET' },
      10000,
    );
    return body.entries ?? [];
  } catch {
    return [];
  }
}

/**
 * Subscribes to live bridge events (status, progress, approval requests).
 *
 * `EventSource` cannot send an Authorization header, so the token goes in the
 * query string here — acceptable because this is loopback and the URL is never
 * logged by the bridge (the audit log records the path only). The stream is what
 * makes the panel show real progress instead of a spinner that lies.
 */
export function subscribe(
  endpoint: BridgeEndpoint,
  onEvent: (event: Record<string, unknown>) => void,
): () => void {
  const token = readToken(endpoint.key);
  if (!token || typeof EventSource === 'undefined') return () => {};
  const source = new EventSource(`${endpoint.base}/events?token=${encodeURIComponent(token)}`);
  source.onmessage = (message) => {
    try {
      onEvent(JSON.parse(message.data) as Record<string, unknown>);
    } catch {
      /* keep-alive or malformed frame */
    }
  };
  source.onerror = () => {
    // EventSource retries on its own; the panel surfaces staleness via statusOf().
  };
  return () => source.close();
}

/** Absolute URL for an asset, usable as a `modelUrl` in the engine. */
export function assetUrl(endpoint: BridgeEndpoint, asset: BridgeAsset): string {
  // asset.url is already `/api/bridge/asset/<kind>/<name>?sig=…&exp=…`: the bridge
  // signs each file for 15 minutes because <img>/GLTFLoader cannot send a bearer
  // token. Keep the query string intact and just re-root the path.
  const origin = endpoint.base.startsWith('http') ? new URL(endpoint.base).origin : window.location.origin;
  const path = asset.url.startsWith('/api/bridge') ? asset.url : `/api/bridge${asset.url}`;
  return `${origin}${path}`;
}
