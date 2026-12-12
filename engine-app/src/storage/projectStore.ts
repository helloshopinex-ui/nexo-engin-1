import { compressDoc, decompressDoc, idbDelete, idbGet, idbGetAll, idbPut } from './db';
import type { ProjectDocument, ProjectSummary, ProjectVersion } from '../engine/types';

interface ProjectRecord {
  id: string;
  summary: ProjectSummary;
  doc: ProjectDocument;
  workspaceId: string;
  ownerId: string;
}

interface VersionRecord {
  key: string;
  projectId: string;
  workspaceId: string;
  version: number;
  createdAt: number;
  label: string;
  size: number;
  data: Uint8Array;
}

/**
 * Local-first project persistence.
 *
 * The same interface is implemented by the cloud adapter, so switching between
 * local and cloud storage is a matter of which provider the UI is pointed at.
 * Local writes are always performed first: the project survives without a
 * network, and the cloud layer is a replication target.
 */
export class LocalProjectStore {
  readonly workspaceId: string;
  readonly ownerId: string;
  constructor(workspaceId: string, ownerId: string) {
    this.workspaceId = workspaceId;
    this.ownerId = ownerId;
  }

  async list(): Promise<ProjectSummary[]> {
    const all = await idbGetAll<ProjectRecord>('projects');
    return all
      .filter((p) => p.workspaceId === this.workspaceId)
      .sort((a, b) => b.summary.updatedAt - a.summary.updatedAt)
      .map((p) => p.summary);
  }

  async get(id: string): Promise<ProjectDocument | null> {
    const record = await idbGet<ProjectRecord>('projects', id);
    return record?.doc ?? null;
  }

  summaryFor(doc: ProjectDocument, version: number, thumbnail?: string): ProjectSummary {
    return {
      id: doc.id,
      name: doc.name,
      description: doc.description,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      entityCount: doc.entities.length,
      thumbnail,
      version,
    };
  }

  /**
   * Saves the document and (optionally) records a compressed version snapshot.
   * A snapshot is written when the previous save is older than `versionEveryMs`
   * or when `forceVersion` is set.
   */
  async save(
    doc: ProjectDocument,
    options: { thumbnail?: string; forceVersion?: boolean; label?: string; versionEveryMs?: number } = {},
  ): Promise<ProjectSummary> {
    const versions = await this.versions(doc.id);
    const latest = versions[0];
    const every = options.versionEveryMs ?? 5 * 60 * 1000;
    const shouldVersion =
      options.forceVersion || !latest || Date.now() - latest.createdAt > every;

    let version = latest?.version ?? 0;
    if (shouldVersion) {
      version = (latest?.version ?? 0) + 1;
      const record: VersionRecord = {
        key: `${doc.id}:${version}`,
        projectId: doc.id,
        workspaceId: this.workspaceId,
        version,
        createdAt: Date.now(),
        label: options.label ?? `Autosave v${version}`,
        data: compressDoc(doc),
        size: JSON.stringify(doc).length,
      };
      await idbPut('versions', record);
      await this.pruneVersions(doc.id, 40);
    }

    const summary = this.summaryFor(doc, version, options.thumbnail);
    const record: ProjectRecord = {
      id: doc.id,
      summary,
      doc,
      workspaceId: this.workspaceId,
      ownerId: this.ownerId,
    };
    try {
      await idbPut('projects', record);
    } catch (err) {
      console.warn('[nexo] project save failed', err);
    }
    return summary;
  }

  async delete(id: string): Promise<void> {
    await idbDelete('projects', id);
    const versions = await this.versions(id);
    for (const v of versions) await idbDelete('versions', v.key ?? `${id}:${v.version}`);
  }

  async versions(projectId: string): Promise<(ProjectVersion & { key?: string })[]> {
    const all = await idbGetAll<VersionRecord>('versions');
    return all
      .filter((v) => v.projectId === projectId)
      .sort((a, b) => b.version - a.version)
      .map((v) => ({
        key: v.key,
        version: v.version,
        createdAt: v.createdAt,
        label: v.label,
        size: v.size ?? v.data.byteLength,
      }));
  }

  async restoreVersion(projectId: string, version: number): Promise<ProjectDocument | null> {
    const record = await idbGet<VersionRecord>('versions', `${projectId}:${version}`);
    if (!record) return null;
    return decompressDoc<ProjectDocument>(record.data);
  }

  private async pruneVersions(projectId: string, keep: number) {
    const versions = await this.versions(projectId);
    for (const v of versions.slice(keep)) {
      if (v.key) await idbDelete('versions', v.key);
    }
  }

  /** Duplicates a project with a new id (used by "Duplicate" in the hub). */
  async duplicate(doc: ProjectDocument, newId: string, name: string): Promise<ProjectSummary> {
    const copy: ProjectDocument = {
      ...structuredClone(doc),
      id: newId,
      name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    return this.save(copy, { forceVersion: true, label: 'Duplicated project' });
  }
}
