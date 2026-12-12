import { clone } from '../engine/ids';
import type { ProjectDocument } from '../engine/types';

export interface HistoryEntry {
  label: string;
  doc: ProjectDocument;
  at: number;
  /** Group key for coalescing rapid edits (e.g. typing in a number field). */
  mergeKey?: string;
}

/**
 * Snapshot-based undo/redo stack.
 *
 * Documents are small (a few hundred KB at most for typical scenes) and JSON
 * clones are fast; snapshotting keeps every mutation path — UI, gizmo, agent,
 * undo itself — trivially correct compared to command inversion.
 */
export class HistoryStack {
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private limit: number;

  constructor(limit = 80) {
    this.limit = limit;
  }

  push(label: string, doc: ProjectDocument, mergeKey?: string) {
    const top = this.past[this.past.length - 1];
    const now = Date.now();
    if (mergeKey && top && top.mergeKey === mergeKey && now - top.at < 900) {
      // Coalesce: keep the snapshot taken *before* the first edit of the burst —
      // overwriting it with the newer document would make undo a no-op for
      // drags and scrubbing.
      top.at = now;
      this.future = [];
      return;
    }
    this.past.push({ label, doc: clone(doc), at: now, mergeKey });
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  undo(current: ProjectDocument): { doc: ProjectDocument; label: string } | null {
    const entry = this.past.pop();
    if (!entry) return null;
    this.future.push({ label: entry.label, doc: clone(current), at: Date.now() });
    return { doc: entry.doc, label: entry.label };
  }

  redo(current: ProjectDocument): { doc: ProjectDocument; label: string } | null {
    const entry = this.future.pop();
    if (!entry) return null;
    this.past.push({ label: entry.label, doc: clone(current), at: Date.now() });
    return { doc: entry.doc, label: entry.label };
  }

  canUndo() {
    return this.past.length > 0;
  }

  canRedo() {
    return this.future.length > 0;
  }

  undoLabel() {
    return this.past[this.past.length - 1]?.label ?? null;
  }

  redoLabel() {
    return this.future[this.future.length - 1]?.label ?? null;
  }

  /** Human-readable action log consumed by the automation bridge. */
  log(limit = 40): { label: string; at: number }[] {
    return this.past.slice(-limit).map((e) => ({ label: e.label, at: e.at }));
  }

  clear() {
    this.past = [];
    this.future = [];
  }
}
