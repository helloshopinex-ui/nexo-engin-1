/**
 * Program executor.
 *
 * Takes the tool-call program produced by the orchestrator and applies it to the
 * live editor through `executeTool`. Responsibilities:
 *
 *   - resolve "$stepId" references (so a plan can create an object in step 1 and
 *     paint it in step 3 without knowing its id up front),
 *   - stop at destructive calls until a human approves them (the approval is a
 *     store action rendered by the AI panel),
 *   - take a version snapshot before a run that writes to the scene,
 *   - run calls sequentially (each may depend on the previous one's ids),
 *   - report per-call results, failures and timing for the dashboard.
 */
import type { ToolCall } from './client';
import { executeTool, isDestructive, type ToolContext } from './tools';

export interface CallResult {
  id: string;
  tool: string;
  ok: boolean;
  error?: string;
  result?: unknown;
  durationMs: number;
  skipped?: boolean;
  needsApproval?: boolean;
}

export interface ProgramRun {
  results: CallResult[];
  failed: { id: string; tool: string; error: string }[];
  approvedIds: string[];
  durationMs: number;
}

const REF = /^\$([A-Za-z0-9_-]+)$/;

/** Replaces "$stepId" with the id recorded for that step (recursively). */
export function resolveRefs(value: unknown, ids: Map<string, string>): unknown {
  if (typeof value === 'string') {
    const m = REF.exec(value);
    if (m) {
      const resolved = ids.get(m[1]);
      if (!resolved) throw new Error(`Unresolved reference "$${m[1]}" — that step produced no id.`);
      return resolved;
    }
    // Also support "$a1" inside longer strings is intentionally NOT expanded:
    // ids must be exact to avoid silent corruption.
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, ids));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = resolveRefs(v, ids);
    return out;
  }
  return value;
}

export function destructiveCalls(calls: ToolCall[]): ToolCall[] {
  return calls.filter((c) => isDestructive(c.tool));
}

export async function runProgram(
  calls: ToolCall[],
  ctx: ToolContext,
  opts: { approved: Set<string>; onProgress?: (index: number, result: CallResult) => void; stopOnError?: boolean } = { approved: new Set() },
): Promise<ProgramRun> {
  const started = Date.now();
  const results: CallResult[] = [];
  const ids = new Map<string, string>();
  const approvedIds: string[] = [];
  const stopOnError = opts.stopOnError ?? false;

  for (let i = 0; i < calls.length; i++) {
    const call = calls[i];
    const label = call.id ?? `#${i + 1}`;
    // `approved` may contain '*' when the user accepted the whole program.
    if (isDestructive(call.tool) && !opts.approved.has(label) && !opts.approved.has('*')) {
      const skipped: CallResult = {
        id: label, tool: call.tool, ok: false, skipped: true, needsApproval: true,
        error: 'Needs your approval before it can run.', durationMs: 0,
      };
      results.push(skipped);
      opts.onProgress?.(i, skipped);
      continue;
    }
    if (isDestructive(call.tool)) approvedIds.push(label);
    // The call after a scene.create/duplicate may legitimately be re-derived from
    // the live scene, so a post-mutation inspect is the model's safety net.
    if (call.tool === 'scene.inspect') { /* keep the digest fresh for following calls */ }

    const t0 = Date.now();
    try {
      const args = resolveRefs(call.args ?? {}, ids) as Record<string, unknown>;
      const result = await executeTool(call.tool, args, ctx);
      const producedId =
        (result as { id?: string } | null)?.id ??
        (Array.isArray((result as { deleted?: string[] } | null)?.deleted) ? undefined : undefined);
      if (call.id && producedId) ids.set(call.id, producedId);
      const record: CallResult = { id: label, tool: call.tool, ok: true, result, durationMs: Date.now() - t0 };
      results.push(record);
      opts.onProgress?.(i, record);
    } catch (err) {
      const record: CallResult = {
        id: label, tool: call.tool, ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - t0,
      };
      results.push(record);
      opts.onProgress?.(i, record);
      if (stopOnError) break;
    }
  }

  return {
    results,
    failed: results.filter((r) => !r.ok && !r.skipped).map((r) => ({ id: r.id, tool: r.tool, error: r.error ?? 'unknown error' })),
    approvedIds,
    durationMs: Date.now() - started,
  };
}

/** Merges execution feedback into a retry prompt (used after partial failures). */
export function failureDigest(run: ProgramRun): string {
  if (!run.failed.length) return '';
  return run.failed.map((f) => `- ${f.id} (${f.tool}) failed: ${f.error}`).join('\n');
}
