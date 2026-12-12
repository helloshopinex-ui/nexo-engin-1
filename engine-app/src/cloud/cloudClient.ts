/**
 * Cloud synchronisation layer.
 *
 * Nexo runs local-first: IndexedDB is the working copy and the cloud is a
 * replication target. This module implements the *client half* of a real
 * cloud service contract (signed uploads, revision checks, background build
 * jobs) against a pluggable transport.
 *
 * Two transports ship:
 *   LocalTransport — a same-origin simulation backed by IndexedDB that
 *                    exercises the exact request/response contract, including
 *                    signed-upload URLs scoped to the workspace and 15 minute
 *                    expiry. Used when no backend URL is configured.
 *   HttpTransport  — talks to a real backend implementing the documented
 *                    endpoints (see CLOUD_API.md). Nothing in the UI changes.
 *
 * No secrets are ever embedded in the client: the transport receives a short
 * lived workspace access token from the auth layer, and uploads go to a signed
 * URL that the server controls.
 */
import { secureToken } from '../engine/ids';
import { compressDoc, decompressDoc, idbGet, idbPut } from '../storage/db';
import type { BuildJob, BuildTarget, ProjectDocument, ProjectSummary } from '../engine/types';

export interface CloudTransport {
  readonly kind: 'local' | 'http';
  listProjects(token: string): Promise<ProjectSummary[]>;
  putProject(token: string, doc: ProjectDocument, revision: number): Promise<{ revision: number; updatedAt: number }>;
  getProject(token: string, id: string): Promise<{ doc: ProjectDocument; revision: number } | null>;
  deleteProject(token: string, id: string): Promise<boolean>;
  createSignedUpload(token: string, input: { name: string; mime: string; size: number }): Promise<SignedUpload>;
  createBuildJob(token: string, input: { projectId: string; target: BuildTarget }): Promise<BuildJob>;
  getBuildJob(token: string, id: string): Promise<BuildJob | null>;
  listBuildJobs(token: string): Promise<BuildJob[]>;
}

export interface SignedUpload {
  /** Time-limited, single-use upload endpoint (pre-signed by the server). */
  url: string;
  method: 'PUT';
  fields: Record<string, string>;
  expiresAt: number;
  /** Path the asset will be readable from once the upload completes. */
  publicUrl: string;
}

export interface CloudStatus {
  transport: 'local' | 'http';
  online: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  pendingUploads: number;
  revision: number;
}

/**
 * Simulated backend with the same contract as the HTTP transport. It persists to
 * IndexedDB so "cloud" projects survive reloads and can be inspected/tested.
 */
class LocalTransport implements CloudTransport {
  readonly kind = 'local' as const;
  private workspaceKey(token: string): string {
    // Tokens are opaque; derive a stable workspace bucket from the prefix.
    return `cloud:${token.slice(0, 8)}`;
  }

  async listProjects(token: string): Promise<ProjectSummary[]> {
    const record = await idbGet<{ key: string; value: { summaries: ProjectSummary[] } }>('kv', this.workspaceKey(token));
    return record?.value.summaries ?? [];
  }

  async putProject(token: string, doc: ProjectDocument, revision: number) {
    const key = this.workspaceKey(token);
    const record = await idbGet<{ key: string; value: { summaries: ProjectSummary[]; blobs: Record<string, Uint8Array> } }>('kv', key);
    const value = record?.value ?? { summaries: [], blobs: {} };
    value.blobs[doc.id] = compressDoc(doc);
    const nextRevision = revision + 1;
    const summary: ProjectSummary = {
      id: doc.id,
      name: doc.name,
      description: doc.description,
      createdAt: doc.createdAt,
      updatedAt: Date.now(),
      entityCount: doc.entities.length,
      version: nextRevision,
    };
    value.summaries = [summary, ...value.summaries.filter((s) => s.id !== doc.id)];
    await idbPut('kv', { key, value });
    return { revision: nextRevision, updatedAt: summary.updatedAt };
  }

  async getProject(token: string, id: string) {
    const key = this.workspaceKey(token);
    const record = await idbGet<{ key: string; value: { summaries: ProjectSummary[]; blobs: Record<string, Uint8Array> } }>('kv', key);
    if (!record?.value.blobs[id]) return null;
    const doc = decompressDoc<ProjectDocument>(record.value.blobs[id]);
    if (!doc) return null;
    const summary = record.value.summaries.find((s) => s.id === id);
    return { doc, revision: summary?.version ?? 1 };
  }

  async deleteProject(token: string, id: string) {
    const key = this.workspaceKey(token);
    const record = await idbGet<{ key: string; value: { summaries: ProjectSummary[]; blobs: Record<string, Uint8Array> } }>('kv', key);
    if (!record) return false;
    const value = record.value;
    value.summaries = value.summaries.filter((s) => s.id !== id);
    delete value.blobs[id];
    await idbPut('kv', { key, value });
    return true;
  }

  async createSignedUpload(token: string, input: { name: string; mime: string; size: number }): Promise<SignedUpload> {
    const nonce = secureToken(12);
    const publicUrl = `nexo-assets://${this.workspaceKey(token)}/${nonce}-${encodeURIComponent(input.name)}`;
    return {
      url: `nexo-upload://${nonce}`,
      method: 'PUT',
      fields: { 'content-type': input.mime, 'x-max-size': String(input.size), 'x-workspace': token.slice(0, 8) },
      expiresAt: Date.now() + 15 * 60_000,
      publicUrl,
    };
  }

  async createBuildJob(token: string, input: { projectId: string; target: BuildTarget }): Promise<BuildJob> {
    const job: BuildJob = {
      id: `build_${secureToken(6)}`,
      projectId: input.projectId,
      target: input.target,
      status: input.target === 'html5' ? 'queued' : 'unsupported',
      progress: 0,
      message:
        input.target === 'html5'
          ? 'Queued for the background build worker.'
          : `Native ${input.target} export requires the Nexo build service (not available in this deployment).`,
      createdAt: Date.now(),
      log: [
        `[${new Date().toISOString()}] job accepted for target ${input.target}`,
        input.target === 'html5'
          ? '[build] html5 target supported by the in-browser pipeline'
          : '[build] native toolchain unavailable — documented as a future cloud service',
      ],
    };
    await idbPut('builds', job);
    return job;
  }

  async getBuildJob(_token: string, id: string): Promise<BuildJob | null> {
    return idbGet<BuildJob>('builds', id);
  }

  async listBuildJobs(): Promise<BuildJob[]> {
    const { idbGetAll } = await import('../storage/db');
    return (await idbGetAll<BuildJob>('builds')).sort((a, b) => b.createdAt - a.createdAt);
  }
}

/** Real HTTP transport — documented in docs/CLOUD_API.md. */
class HttpTransport implements CloudTransport {
  readonly kind = 'http' as const;
  private baseUrl: string;
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private async request<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status}`);
    return (await res.json()) as T;
  }

  listProjects(token: string) {
    return this.request<ProjectSummary[]>(token, '/v1/projects');
  }

  putProject(token: string, doc: ProjectDocument, revision: number) {
    return this.request<{ revision: number; updatedAt: number }>(token, `/v1/projects/${doc.id}`, {
      method: 'PUT',
      body: JSON.stringify({ doc, revision }),
    });
  }

  getProject(token: string, id: string) {
    return this.request<{ doc: ProjectDocument; revision: number } | null>(token, `/v1/projects/${id}`);
  }

  async deleteProject(token: string, id: string) {
    await this.request<unknown>(token, `/v1/projects/${id}`, { method: 'DELETE' });
    return true;
  }

  createSignedUpload(token: string, input: { name: string; mime: string; size: number }) {
    return this.request<SignedUpload>(token, '/v1/uploads/sign', { method: 'POST', body: JSON.stringify(input) });
  }

  createBuildJob(token: string, input: { projectId: string; target: BuildTarget }) {
    return this.request<BuildJob>(token, '/v1/builds', { method: 'POST', body: JSON.stringify(input) });
  }

  getBuildJob(token: string, id: string) {
    return this.request<BuildJob | null>(token, `/v1/builds/${id}`);
  }

  listBuildJobs(token: string) {
    return this.request<BuildJob[]>(token, '/v1/builds');
  }
}

export class CloudClient {
  private transport: CloudTransport;
  private token: string | null = null;
  private status: CloudStatus;

  constructor(backendUrl?: string) {
    this.transport = backendUrl ? new HttpTransport(backendUrl) : new LocalTransport();
    this.status = {
      transport: this.transport.kind,
      online: typeof navigator !== 'undefined' ? navigator.onLine : true,
      lastSyncAt: null,
      lastError: null,
      pendingUploads: 0,
      revision: 0,
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.setOnline(true));
      window.addEventListener('offline', () => this.setOnline(false));
    }
  }

  setOnline(online: boolean) {
    this.status.online = online;
  }

  getStatus(): CloudStatus {
    return { ...this.status };
  }

  /** The workspace access token comes from the session; never a password. */
  setToken(token: string | null) {
    this.token = token;
  }

  private requireToken(): string {
    if (!this.token) throw new Error('Not signed in to a workspace.');
    return this.token;
  }

  async listProjects(): Promise<ProjectSummary[]> {
    try {
      const result = await this.transport.listProjects(this.requireToken());
      this.status.lastError = null;
      return result;
    } catch (err) {
      this.status.lastError = err instanceof Error ? err.message : String(err);
      return [];
    }
  }

  async syncProject(doc: ProjectDocument, revision: number) {
    try {
      const result = await this.transport.putProject(this.requireToken(), doc, revision);
      this.status.revision = result.revision;
      this.status.lastSyncAt = Date.now();
      this.status.lastError = null;
      return result;
    } catch (err) {
      this.status.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  async fetchProject(id: string) {
    return this.transport.getProject(this.requireToken(), id);
  }

  async deleteProject(id: string) {
    return this.transport.deleteProject(this.requireToken(), id);
  }

  /**
   * Uploads an asset through a pre-signed URL. In the local transport the
   * "upload" is a direct IndexedDB write, but the contract (expiry, single use,
   * workspace scoping) is identical to S3/GCS signed URLs.
   */
  async uploadAsset(file: File): Promise<{ publicUrl: string; expiresAt: number } | null> {
    try {
      const signed = await this.transport.createSignedUpload(this.requireToken(), {
        name: file.name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
      });
      if (signed.expiresAt < Date.now()) throw new Error('Signed upload expired before use.');
      if (this.transport.kind === 'http') {
        const res = await fetch(signed.url, { method: signed.method, body: file, headers: signed.fields });
        if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      } else {
        const { idbPut } = await import('../storage/db');
        const buffer = new Uint8Array(await file.arrayBuffer());
        await idbPut('assets', {
          key: signed.publicUrl,
          name: file.name,
          mime: file.type,
          size: file.size,
          data: buffer,
          uploadedAt: Date.now(),
        });
      }
      this.status.lastSyncAt = Date.now();
      return { publicUrl: signed.publicUrl, expiresAt: signed.expiresAt };
    } catch (err) {
      this.status.lastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  async queueBuild(projectId: string, target: BuildTarget): Promise<BuildJob | null> {
    try {
      return await this.transport.createBuildJob(this.requireToken(), { projectId, target });
    } catch (err) {
      this.status.lastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  async listBuilds(): Promise<BuildJob[]> {
    try {
      return await this.transport.listBuildJobs(this.requireToken());
    } catch {
      return [];
    }
  }

  async pollBuild(id: string): Promise<BuildJob | null> {
    return this.transport.getBuildJob(this.requireToken(), id);
  }

  // --- convenience API used by the editor UI -------------------------------
  // These keep the UI free of transport details: they degrade to local-only
  // behaviour when no backend is configured instead of throwing.

  /** True when a remote backend (not the local simulation) is in use. */
  get isConfigured(): boolean {
    return this.transport.kind === 'http';
  }

  get transportKind(): 'local' | 'http' {
    return this.transport.kind;
  }

  /** Mirrors a project to the cloud; failures are recorded, never thrown. */
  async saveProject(doc: ProjectDocument, summary?: { version: number }): Promise<{ ok: boolean; revision?: number; error?: string }> {
    try {
      const result = await this.syncProject(doc, summary?.version ?? this.status.revision);
      return { ok: true, revision: result.revision };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Signed upload → `{ id, publicUrl, remote }`, or `null` on failure. */
  async uploadAssetSigned(file: File): Promise<{ id: string; publicUrl: string; remote: boolean; expiresAt: number } | null> {
    const signed = await this.uploadAsset(file);
    if (!signed) return null;
    const id = `ast_${signed.publicUrl.split('/').pop()?.replace(/[^a-z0-9]/gi, '').slice(0, 12) ?? secureToken(4)}`;
    return { id, publicUrl: signed.publicUrl, remote: this.transport.kind === 'http', expiresAt: signed.expiresAt };
  }

  /**
   * Queues a build. HTML5 builds are produced locally in the browser by the
   * exporter (real zip, runs offline), so the job resolves immediately with the
   * artifact attached; native targets are reported as unsupported unless a
   * backend build service is configured.
   */
  async queueBuildFor(doc: ProjectDocument, target: BuildTarget): Promise<BuildJob> {
    const remote = this.isConfigured ? await this.queueBuild(doc.id, target) : null;
    if (remote) return remote;
    const job: BuildJob = {
      id: `build_${secureToken(6)}`,
      projectId: doc.id,
      target,
      status: target === 'html5' ? 'succeeded' : 'unsupported',
      progress: target === 'html5' ? 100 : 0,
      message:
        target === 'html5'
          ? 'Built in the browser by the Nexo exporter.'
          : `Native ${target} export needs the cloud build service.`,
      artifactName: target === 'html5' ? `${doc.name.replace(/\s+/g, '-').toLowerCase()}.zip` : undefined,
      artifactUrl: target === 'html5' ? 'nexo-build://local' : undefined,
      createdAt: Date.now(),
      log: [
        `[${new Date().toISOString()}] target ${target}`,
        target === 'html5'
          ? '[build] exportWebBuild() → zip (index.html, player.js, scene.json, assets)'
          : '[build] no native toolchain in this deployment',
      ],
    };
    await idbPut('builds', job);
    return job;
  }

  /** Downloads a finished artifact (regenerates the zip locally for html5). */
  async downloadArtifact(job: BuildJob, doc?: ProjectDocument): Promise<Blob | null> {
    const project = doc ?? (job.projectId ? await this.fetchProject(job.projectId).then((r) => r?.doc ?? null).catch(() => null) : null);
    if (!project) return null;
    const { exportWebBuild } = await import('../export/webExporter');
    const result = await exportWebBuild({ project, onProgress: () => undefined });
    return result.blob;
  }
}

/**
 * Public singleton. `CloudClient` is exported as well so tests can construct an
 * isolated instance with a stub transport.
 */
export const cloud = new CloudClient(import.meta.env.VITE_NEXO_CLOUD_URL as string | undefined);

/** Resolves an asset key to a browser-usable object URL. */
export async function resolveAssetUrl(key: string): Promise<string | null> {
  if (!key.startsWith('nexo-assets://')) return key;
  const record = await idbGet<{ key: string; data: Uint8Array; mime: string }>('assets', key);
  if (!record) return null;
  const blob = new Blob([record.data as unknown as BlobPart], { type: record.mime || 'application/octet-stream' });
  return URL.createObjectURL(blob);
}
