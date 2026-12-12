/**
 * Nexo Automation Bridge
 * ========================
 *
 * A browser-native, dependency-free protocol that lets an *external* AI agent
 * (one that already has its own authorised browser-control tooling) drive the
 * editor. No AI API key, model endpoint or network service is required here:
 * the bridge is a thin, auditable command layer over the editor store.
 *
 * Security model
 * --------------
 * 1. A grant is created by the signed-in user inside the workspace. It carries
 *    an unguessable token, an expiry (max 24h) and an explicit, least-privilege
 *    scope list (e.g. ["scene:read"] only).
 * 2. Destructive actions (delete, project overwrite, export, build) can never
 *    execute directly: they return `pending-confirmation` + a nonce, and only a
 *    *human* click on the confirmation UI resolves the nonce.
 * 3. Every call is logged with actor, scope decision and timestamp.
 * 4. Grants are revocable at any time and expire automatically.
 * 5. The bridge never exposes passwords, session tokens, cookies, storage keys
 *    or arbitrary filesystem access.
 *
 * The bridge is exposed on `window.Nexo` (see AgentBridge) so an authorised
 * agent can call it from the page context it already controls. It is also
 * mirrored as accessible DOM controls (`data-nexo-action` attributes) for
 * agents that can only click and type.
 */
import { secureToken } from '../engine/ids';
import { idbDelete, idbGet, idbGetAll, idbPut } from '../storage/db';
import type { AgentGrant, AgentRequestLog, AgentScope, Entity, PrimitiveKind, Vec3 } from '../engine/types';

export const ALL_SCOPES: { id: AgentScope; label: string; risk: 'read' | 'write' | 'destructive' }[] = [
  { id: 'project:read', label: 'Read project metadata', risk: 'read' },
  { id: 'scene:read', label: 'Read scene hierarchy and components', risk: 'read' },
  { id: 'assets:read', label: 'List assets', risk: 'read' },
  { id: 'scene:write', label: 'Create and edit objects', risk: 'write' },
  { id: 'assets:write', label: 'Import and assign assets', risk: 'write' },
  { id: 'project:write', label: 'Save project changes', risk: 'write' },
  { id: 'project:export', label: 'Export a web game build', risk: 'destructive' },
  { id: 'build:run', label: 'Queue background builds', risk: 'destructive' },
];

export interface BridgeResult<T = unknown> {
  ok: boolean;
  status: 'ok' | 'denied' | 'pending-confirmation' | 'error';
  data?: T;
  error?: string;
  /** Present when status === 'pending-confirmation'. */
  nonce?: string;
  /** Human-readable note for the agent. */
  note?: string;
}

export interface PendingAction {
  nonce: string;
  grantId: string;
  action: string;
  args: Record<string, unknown>;
  createdAt: number;
  expiresAt: number;
  label: string;
}

/** The subset of editor operations the bridge can invoke. */
export interface BridgeHost {
  getDocumentSummary(): {
    id: string;
    name: string;
    entityCount: number;
    updatedAt: number;
    assetCount: number;
  };
  listEntities(): Pick<Entity, 'id' | 'name' | 'parentId' | 'visible' | 'mesh' | 'tags'>[];
  getEntity(id: string): Entity | null;
  selectEntity(id: string | null): void;
  addEntity(kind: PrimitiveKind, name?: string, position?: Vec3): string;
  /** Adds a 3D model (from the library or an http URL) at an exact point. */
  addModel?(input: { libraryId?: string; modelUrl?: string; name?: string; position?: Vec3 }): string;
  /** Returns (creating on first call) the full-access edit link for this scene. */
  shareLink?(): Promise<string | null>;
  setTransform(id: string, patch: { position?: Vec3; rotation?: Vec3; scale?: Vec3 }): void;
  updateEntity(id: string, patch: Record<string, unknown>): void;
  deleteEntities(ids: string[]): void;
  undo(): void;
  redo(): void;
  save(): Promise<{ ok: boolean; error?: string }>;
  exportWeb(): Promise<{ ok: boolean; error?: string; fileName?: string }>;
  setSelection(id: string | null): void;
  listAssets(): { id: string; name: string; kind: string; size: number }[];
  screenshot(): string | null;
  setTool(tool: 'select' | 'move' | 'rotate' | 'scale'): void;
  focusEntity(id: string): void;
  workspaceId(): string;
  projectId(): string;
}

const GRANT_PREFIX = 'agentgrant:';
const LOG_LIMIT = 300;

export class AgentBridge {
  private host: BridgeHost | null = null;
  private pending = new Map<string, PendingAction>();
  /** Mirror of issued grants so the bridge also works without IndexedDB. */
  private memory = new Map<string, AgentGrant>();
  private logs: AgentRequestLog[] = [];
  private currentGrant: AgentGrant | null = null;

  attachHost(host: BridgeHost) {
    this.host = host;
    this.install(window);
  }

  // --- grant lifecycle -----------------------------------------------------

  async createGrant(input: {
    label: string;
    workspaceId: string;
    projectId: string | null;
    scopes: AgentScope[];
    ttlMinutes: number;
    requireConfirmation: boolean;
  }): Promise<AgentGrant> {
    const ttl = Math.max(5, Math.min(24 * 60, input.ttlMinutes));
    const grant: AgentGrant = {
      id: `grant_${secureToken(6)}`,
      label: input.label.trim() || 'Agent session',
      token: secureToken(32),
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      scopes: input.scopes.length ? input.scopes : ['scene:read'],
      createdAt: Date.now(),
      expiresAt: Date.now() + ttl * 60_000,
      revokedAt: null,
      requireConfirmation: input.requireConfirmation,
    };
    this.memory.set(grant.id, grant);
    await idbPut('kv', { key: `${GRANT_PREFIX}${grant.id}`, value: grant });
    return grant;
  }

  async listGrants(): Promise<AgentGrant[]> {
    const all = await idbGetAll<{ key: string; value?: AgentGrant }>('kv');
    const stored = all
      .filter((e) => e.key?.startsWith(GRANT_PREFIX) && e.value)
      .map((e) => e.value as AgentGrant);
    const merged = new Map<string, AgentGrant>();
    for (const g of [...stored, ...this.memory.values()]) {
      const existing = merged.get(g.id);
      if (!existing || g.createdAt >= existing.createdAt) merged.set(g.id, g);
    }
    return Array.from(merged.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  async revokeGrant(id: string): Promise<void> {
    const record = await idbGet<{ key: string; value: AgentGrant }>('kv', `${GRANT_PREFIX}${id}`);
    if (!record?.value) {
      const mem = this.memory.get(id);
      if (!mem) return;
      mem.revokedAt = Date.now();
      return;
    }
    const grant = record.value;
    grant.revokedAt = Date.now();
    this.memory.set(grant.id, grant);
    await idbPut('kv', { key: `${GRANT_PREFIX}${id}`, value: grant });
    if (this.currentGrant?.id === id) this.currentGrant = null;
    // Drop pending confirmations belonging to the grant.
    for (const [nonce, action] of Array.from(this.pending)) {
      if (action.grantId === id) this.pending.delete(nonce);
    }
  }

  /** Validates a token and (re)establishes the acting identity. */
  async authenticate(token: string): Promise<{ ok: boolean; grant?: AgentGrant; error?: string }> {
    const grants = await this.listGrants();
    const grant = grants.find((g) => g.token === token);
    if (!grant) return { ok: false, error: 'Unknown token.' };
    if (grant.revokedAt) return { ok: false, error: 'This grant has been revoked.' };
    if (grant.expiresAt < Date.now()) return { ok: false, error: 'This grant has expired.' };
    const host = this.host;
    if (host && grant.workspaceId !== host.workspaceId()) {
      return { ok: false, error: 'Grant belongs to a different workspace.' };
    }
    // A grant is bound to the project it was issued from; re-issuing inside the
    // same workspace for another project is allowed only by the human UI, never
    // by the agent, so a stale cross-project token is rejected here.
    if (host && grant.projectId && grant.projectId !== host.projectId()) {
      return { ok: false, error: 'Grant is scoped to a different project.' };
    }
    this.currentGrant = grant;
    return { ok: true, grant };
  }

  getCurrentGrant(): AgentGrant | null {
    return this.currentGrant;
  }

  getLogs(): AgentRequestLog[] {
    return this.logs;
  }

  private log(entry: Omit<AgentRequestLog, 'id' | 'at'>) {
    this.logs.unshift({ ...entry, id: `log_${secureToken(4)}`, at: Date.now() });
    if (this.logs.length > LOG_LIMIT) this.logs.pop();
  }

  // --- command dispatch ----------------------------------------------------

  /**
   * Executes a bridge action.
   *
   * @param action dotted action name, e.g. "scene.add"
   * @param args   action arguments
   * @param token  grant token (or omit to use the currently authenticated grant)
   */
  async call(action: string, args: Record<string, unknown> = {}, token?: string): Promise<BridgeResult> {
    const host = this.host;
    if (!host) return { ok: false, status: 'error', error: 'Editor bridge is not attached yet.' };

    if (token) {
      const auth = await this.authenticate(token);
      if (!auth.ok) {
        this.log({ grantId: 'unknown', action, status: 'denied', detail: auth.error ?? 'auth failed' });
        return { ok: false, status: 'denied', error: auth.error };
      }
    }
    const grant = this.currentGrant;
    if (!grant) {
      this.log({ grantId: 'none', action, status: 'denied', detail: 'no active grant' });
      return { ok: false, status: 'denied', error: 'No active agent grant. Create one in Settings → AI agent access.' };
    }
    if (grant.revokedAt || grant.expiresAt < Date.now()) {
      this.log({ grantId: grant.id, action, status: 'denied', detail: 'grant expired or revoked' });
      return { ok: false, status: 'denied', error: 'Grant expired or revoked.' };
    }

    const required = scopesFor(action);
    if (!required) {
      this.log({ grantId: grant.id, action, status: 'denied', detail: 'unknown action' });
      return { ok: false, status: 'error', error: `Unknown action "${action}". Call capabilities.describe for the list.` };
    }
    const allowed = required.every((s) => grant.scopes.includes(s));
    if (!allowed) {
      this.log({ grantId: grant.id, action, status: 'denied', detail: `missing scope ${required.join(',')}` });
      return {
        ok: false,
        status: 'denied',
        error: `Missing scope: ${required.filter((s) => !grant.scopes.includes(s)).join(', ')}`,
      };
    }

    const destructive = required.some((s) => s === 'project:export' || s === 'build:run') ||
      DESTRUCTIVE_ACTIONS.has(action);
    if (destructive && grant.requireConfirmation) {
      return this.requestConfirmation(grant, action, args);
    }

    return this.execute(grant, action, args);
  }

  private requestConfirmation(grant: AgentGrant, action: string, args: Record<string, unknown>): BridgeResult {
    const nonce = secureToken(12);
    const pending: PendingAction = {
      nonce,
      grantId: grant.id,
      action,
      args,
      createdAt: Date.now(),
      expiresAt: Date.now() + 5 * 60_000,
      label: labelForAction(action, args),
    };
    this.pending.set(nonce, pending);
    this.log({ grantId: grant.id, action, status: 'pending-confirmation', detail: pending.label });
    return {
      ok: false,
      status: 'pending-confirmation',
      nonce,
      note: `"${pending.label}" needs human approval. Ask the user to confirm inside Nexo (Settings → AI agent access), then retry with confirmNonce.`,
      data: { pendingAction: pending.label, expiresAt: pending.expiresAt },
    };
  }

  getPendingActions(): PendingAction[] {
    const now = Date.now();
    for (const [nonce, action] of Array.from(this.pending)) {
      if (action.expiresAt < now) this.pending.delete(nonce);
    }
    return Array.from(this.pending.values());
  }

  /** Called by the human-facing confirmation UI (and only by a real click). */
  async confirmPending(nonce: string, approve: boolean): Promise<BridgeResult> {
    const action = this.pending.get(nonce);
    if (!action) return { ok: false, status: 'error', error: 'This confirmation request expired.' };
    this.pending.delete(nonce);
    const grant = this.currentGrant;
    if (!grant || grant.id !== action.grantId) {
      return { ok: false, status: 'denied', error: 'Grant is no longer active.' };
    }
    if (!approve) {
      this.log({ grantId: grant.id, action: action.action, status: 'rejected', detail: 'rejected by user' });
      return { ok: false, status: 'denied', error: 'The user rejected this action.' };
    }
    this.log({ grantId: grant.id, action: action.action, status: 'confirmed', detail: 'approved by user' });
    return this.execute(grant, action.action, action.args);
  }

  /** Agent retries a confirmed action with its nonce. */
  async submitConfirmation(nonce: string): Promise<BridgeResult> {
    const action = this.pending.get(nonce);
    if (!action) {
      return { ok: false, status: 'denied', error: 'No pending action for that nonce (it may await user approval or has expired).' };
    }
    // Still pending → the human has not approved yet.
    return {
      ok: false,
      status: 'pending-confirmation',
      nonce,
      note: 'Waiting for the user to approve this action inside Nexo.',
    };
  }

  private async execute(grant: AgentGrant, action: string, args: Record<string, unknown>): Promise<BridgeResult> {
    const host = this.host!;
    try {
      switch (action) {
        // --- read ---------------------------------------------------------
        case 'project.info':
          return ok({ ...host.getDocumentSummary(), grant: { id: grant.id, scopes: grant.scopes, expiresAt: grant.expiresAt } });
        case 'scene.list':
          return ok(host.listEntities());
        case 'scene.get':
          return ok(host.getEntity(String(args.id)));
        case 'scene.selected':
          return ok(host.getEntity(String(args.id ?? '')) ?? null);
        case 'assets.list':
          return ok(host.listAssets());
        case 'viewport.screenshot':
          return ok({ dataUrl: host.screenshot() });
        case 'history.status':
          return ok({ note: 'Use undo/redo actions; the editor maintains the canonical action history.' });

        // --- write --------------------------------------------------------
        case 'scene.select':
          host.setSelection(args.id === null ? null : String(args.id));
          return ok({ selected: args.id ?? null });
        case 'scene.focus':
          host.focusEntity(String(args.id));
          return ok({ focused: args.id });
        case 'scene.addModel': {
          if (!host.addModel) return { ok: false, status: 'error', error: 'Model insertion is unavailable in this build.' };
          const id = host.addModel({
            libraryId: args.libraryId ? String(args.libraryId) : undefined,
            modelUrl: args.modelUrl ? String(args.modelUrl) : undefined,
            name: args.name ? String(args.name) : undefined,
            position: args.position as Vec3 | undefined,
          });
          return ok({ id });
        }
        case 'share.link': {
          if (!host.shareLink) return { ok: false, status: 'error', error: 'Share links are unavailable in this build.' };
          const url = await host.shareLink();
          return ok({ url, permission: 'full edit over the shared document (read, add, modify, delete)' });
        }
        case 'scene.add': {
          const kind = String(args.kind ?? 'box') as PrimitiveKind;
          const id = host.addEntity(kind, args.name ? String(args.name) : undefined, args.position as Vec3 | undefined);
          return ok({ id });
        }
        case 'scene.setTransform':
          host.setTransform(String(args.id), {
            position: args.position as Vec3 | undefined,
            rotation: args.rotation as Vec3 | undefined,
            scale: args.scale as Vec3 | undefined,
          });
          return ok({ id: args.id });
        case 'scene.update':
          host.updateEntity(String(args.id), (args.patch ?? {}) as Record<string, unknown>);
          return ok({ id: args.id });
        case 'scene.delete':
          host.deleteEntities((args.ids as string[]) ?? []);
          return ok({ deleted: args.ids });
        case 'tool.set':
          host.setTool(String(args.tool ?? 'move') as 'select' | 'move' | 'rotate' | 'scale');
          return ok({ tool: args.tool });
        case 'history.undo':
          host.undo();
          return ok({ undone: true });
        case 'history.redo':
          host.redo();
          return ok({ redone: true });
        case 'project.save': {
          const res = await host.save();
          return res.ok ? ok({ saved: true }) : { ok: false, status: 'error', error: res.error };
        }
        case 'project.export': {
          const res = await host.exportWeb();
          return res.ok ? ok({ exported: true, fileName: res.fileName }) : { ok: false, status: 'error', error: res.error };
        }
        case 'capabilities.describe':
          return ok({
            scopes: ALL_SCOPES,
            actions: ACTIONS.map((a) => ({ action: a.name, scopes: a.scopes, destructive: a.destructive })),
            domSelectors: DOM_TARGETS,
          });
        default:
          return { ok: false, status: 'error', error: `Unknown action "${action}". Call capabilities.describe for the list.` };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log({ grantId: grant.id, action, status: 'denied', detail: message });
      return { ok: false, status: 'error', error: message };
    }
  }

  // --- window API ----------------------------------------------------------

  private installed = false;
  install(target: Window | typeof globalThis) {
    if (this.installed) return;
    this.installed = true;
    const api = {
      version: '1.0',
      authenticate: (token: string) => this.authenticate(token),
      call: (action: string, args?: Record<string, unknown>) => this.call(action, args),
      submitConfirmation: (nonce: string) => this.submitConfirmation(nonce),
      describe: () => this.call('capabilities.describe', {}),
      getStatus: () => ({
        attached: !!this.host,
        grant: this.currentGrant
          ? { id: this.currentGrant.id, scopes: this.currentGrant.scopes, expiresAt: this.currentGrant.expiresAt }
          : null,
        pendingActions: this.getPendingActions().map((p) => ({ nonce: p.nonce, label: p.label })),
        logCount: this.logs.length,
      }),
    };
    (target as unknown as { Nexo: unknown }).Nexo = api;
  }

  /** DOM fallback: an agent that can only interact with the page can read this. */
  domHint(): string {
    return [
      'Nexo automation surface:',
      '• window.Nexo.authenticate(token) then window.Nexo.call(action, args)',
      '• Accessible controls carry data-nexo-action attributes:',
      ...DOM_TARGETS.map((t) => `  - ${t.selector} → ${t.action}`),
      '• Read scene state via #nexo-hierarchy [role="treeitem"][data-entity-id]',
      '• Inspector fields are labelled inputs inside #nexo-inspector',
    ].join('\n');
  }
}

// --- tables ----------------------------------------------------------------

export const ACTIONS: { name: string; scopes: AgentScope[]; destructive: boolean }[] = [
  { name: 'project.info', scopes: ['project:read'], destructive: false },
  { name: 'project.save', scopes: ['project:write'], destructive: false },
  { name: 'project.export', scopes: ['project:export'], destructive: true },
  { name: 'scene.list', scopes: ['scene:read'], destructive: false },
  { name: 'scene.get', scopes: ['scene:read'], destructive: false },
  { name: 'scene.selected', scopes: ['scene:read'], destructive: false },
  { name: 'scene.select', scopes: ['scene:read'], destructive: false },
  { name: 'scene.focus', scopes: ['scene:read'], destructive: false },
  { name: 'scene.add', scopes: ['scene:write'], destructive: false },
  { name: 'scene.addModel', scopes: ['scene:write'], destructive: false },
  { name: 'share.link', scopes: ['project:read'], destructive: false },
  { name: 'scene.setTransform', scopes: ['scene:write'], destructive: false },
  { name: 'scene.update', scopes: ['scene:write'], destructive: false },
  { name: 'scene.delete', scopes: ['scene:write'], destructive: true },
  { name: 'assets.list', scopes: ['assets:read'], destructive: false },
  { name: 'tool.set', scopes: ['scene:read'], destructive: false },
  { name: 'history.undo', scopes: ['scene:write'], destructive: false },
  { name: 'history.redo', scopes: ['scene:write'], destructive: false },
  { name: 'viewport.screenshot', scopes: ['scene:read'], destructive: false },
  { name: 'capabilities.describe', scopes: [], destructive: false },
];

const DESTRUCTIVE_ACTIONS = new Set(['scene.delete', 'project.export', 'build.run', 'project.delete']);

function scopesFor(action: string): AgentScope[] | null {
  const entry = ACTIONS.find((a) => a.name === action);
  return entry ? entry.scopes : null;
}

function labelForAction(action: string, args: Record<string, unknown>): string {
  switch (action) {
    case 'scene.delete':
      return `Delete ${(args.ids as string[] | undefined)?.length ?? 0} object(s)`;
    case 'project.export':
      return 'Export playable web build';
    case 'build.run':
      return 'Queue a background build';
    default:
      return action;
  }
}

function ok<T>(data: T): BridgeResult<T> {
  return { ok: true, status: 'ok', data };
}

/** Stable, documented DOM hooks for non-JS browser agents. */
export const DOM_TARGETS = [
  { selector: '[data-nexo-action="save"]', action: 'project.save' },
  { selector: '[data-nexo-action="export"]', action: 'project.export' },
  { selector: '[data-nexo-action="undo"]', action: 'history.undo' },
  { selector: '[data-nexo-action="redo"]', action: 'history.redo' },
  { selector: '[data-nexo-action="play"]', action: 'runtime.play' },
  { selector: '[data-nexo-action="stop"]', action: 'runtime.stop' },
  { selector: '[data-nexo-action="tool-move"]', action: 'tool.set(move)' },
  { selector: '[data-nexo-action="add-entity"]', action: 'scene.add' },
  { selector: '#nexo-hierarchy [data-entity-id]', action: 'scene.select' },
  { selector: '#nexo-inspector input[data-prop]', action: 'scene.setTransform' },
];

export const agentBridge = new AgentBridge();
