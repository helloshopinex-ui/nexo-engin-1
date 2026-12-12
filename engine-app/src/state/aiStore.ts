/**
 * AI orchestrator state.
 *
 * Holds the conversation, the live pipeline (understanding → plan → program →
 * review → execution → verification), per-provider status and the approval
 * queue. All model calls go to the local AI server; this store never sees a key.
 */
import { create } from 'zustand';
import { aiClient, AIError, type AISettings, type PlanResult, type Program, type ProviderStatus, type ReviewResult, type ToolCall, type VerifyResult } from '../ai/client';
import type { CallResult, ProgramRun } from '../ai/runner';
import { mechanicalChecks, mergeVerification } from '../ai/verifyScene';
import { useEditor } from './editorStore';
import type { ProjectDocument } from '../engine/types';
import { idbDelete, idbGet, idbPut } from '../storage/db';

export type Phase =
  | 'idle'
  | 'understanding'
  | 'planning'
  | 'implementing'
  | 'reviewing'
  | 'awaiting-approval'
  | 'executing'
  | 'verifying'
  | 'done'
  | 'error'
  | 'cancelled';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  at: number;
  /** Detailed artefacts attached to an assistant message. */
  plan?: PlanResult;
  program?: Program;
  review?: ReviewResult;
  verify?: VerifyResult;
  run?: ProgramRun;
  visual?: { score: number | null; issues: string[]; suggestions: string[] };
  error?: string;
  translated?: { english: string; language: string };
}

export interface RunnerContext {
  execute: (calls: ToolCall[], approved: Set<string>, onProgress: (i: number, r: CallResult) => void) => Promise<ProgramRun>;
  digest: () => unknown;
  screenshot: () => string | null;
  snapshot: () => Promise<string | null>;
  /** The document as it was before the run, for deterministic verification. */
  snapshotDoc: () => ProjectDocument | null;
}

interface AIState {
  open: boolean;
  phase: Phase;
  progress: number;
  statusText: string;
  providers: ProviderStatus[];
  settings: AISettings | null;
  serverOnline: boolean;
  serverError: string | null;
  messages: ChatMessage[];
  pending: { calls: ToolCall[]; program: Program; message: string } | null;
  currentCall: string | null;
  callResults: CallResult[];
  history: { message: string; summary?: string }[];
  log: { at: number; level: 'info' | 'warn' | 'error'; text: string }[];
  lastRun: ProgramRun | null;
  autoVisualReview: boolean;
  busy: boolean;
  /** AI result held aside until the user explicitly approves it. */
  draft: { before: ProjectDocument; after: ProjectDocument; createdAt: number; summary: string } | null;

  // actions
  setOpen: (open: boolean) => void;
  toggle: () => void;
  refresh: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  saveSettings: (patch: Partial<AISettings>) => Promise<void>;
  testProvider: (id: string) => Promise<{ ok: boolean; error?: string; latencyMs?: number; note?: string }>;
  clear: () => void;
  logLine: (level: 'info' | 'warn' | 'error', text: string) => void;
  setAutoVisualReview: (on: boolean) => void;
  cancel: () => void;
  send: (text: string, ctx: RunnerContext, options?: { approve?: boolean }) => Promise<void>;
  submit: (text: string, ctx: RunnerContext) => Promise<void>;
  approvePlan: (ctx: RunnerContext) => Promise<void>;
  discardPlan: () => void;
  approveDraft: () => void;
  rejectDraft: () => void;
}

const uid = () => `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

let abort = false;

/**
 * Wraps a pipeline call with a bounded retry for provider rate limits so a
 * transient 429 from one vendor does not surface as a failed task.
 */
async function withRetry<T>(fn: () => Promise<T>, onWait?: (ms: number, attempt: number) => void, tries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const retryable = err instanceof AIError ? err.retryable : false;
      if (!retryable || attempt === tries || abort) break;
      const wait = Math.min(err instanceof AIError && err.retryAfterMs ? err.retryAfterMs : 4000, 65_000);
      onWait?.(wait, attempt);
      await new Promise((r) => setTimeout(r, wait));
      if (abort) break;
    }
  }
  throw lastErr;
}

/** Human-readable provider failure with the affected providers listed. */
function friendly(err: unknown): string {
  if (err instanceof AIError) {
    if (err.code === 'offline') return err.message;
    if (err.provider) return `${err.provider}: ${err.message}`;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

export const useAI = create<AIState>((set, get) => ({
  open: false,
  phase: 'idle',
  progress: 0,
  statusText: '',
  providers: [],
  settings: null,
  serverOnline: false,
  serverError: null,
  messages: [],
  pending: null,
  currentCall: null,
  callResults: [],
  history: [],
  log: [],
  lastRun: null,
  autoVisualReview: true,
  busy: false,
  draft: null,

  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),

  logLine: (level, text) =>
    set((s) => ({ log: [{ at: Date.now(), level, text }, ...s.log].slice(0, 200) })),

  setAutoVisualReview: (on) => set({ autoVisualReview: on }),

  refresh: async () => {
    try {
      const { providers, settings } = await aiClient.providers();
      set({ providers, settings, serverOnline: true, serverError: null });
    } catch (err) {
      set({ serverOnline: false, serverError: friendly(err) });
    }
  },

  refreshSettings: async () => {
    const { settings } = await aiClient.providers();
    set({ settings });
  },

  saveSettings: async (patch) => {
    const { settings } = await aiClient.settings(patch);
    set({ settings });
    await get().refresh();
  },

  testProvider: async (id) => {
    get().logLine('info', `Testing ${id}…`);
    try {
      const res = await aiClient.test(id);
      get().logLine(res.ok ? 'info' : 'error', `${id}: ${res.ok ? `ok in ${res.latencyMs} ms (${res.model})` : res.error}`);
      if (res.note) get().logLine('warn', `${id}: ${res.note}`);
      await get().refresh();
      return { ok: res.ok, error: res.error, latencyMs: res.latencyMs, note: res.note };
    } catch (err) {
      const message = friendly(err);
      get().logLine('error', `${id}: ${message}`);
      return { ok: false, error: message };
    }
  },

  clear: () => set({ messages: [], pending: null, phase: 'idle', progress: 0, callResults: [], lastRun: null, statusText: '' }),

  cancel: () => {
    abort = true;
    set({ phase: 'cancelled', busy: false, statusText: 'Cancelled by user', currentCall: null });
    get().logLine('warn', 'Run cancelled by user');
  },

  discardPlan: () => {
    set({ pending: null, phase: 'idle', progress: 0, statusText: 'Plan discarded' });
    get().logLine('info', 'Plan discarded');
  },

  approveDraft: () => {
    const draft = get().draft;
    if (!draft) return;
    useEditor.getState().resetDocument(draft.after);
    set({ draft: null });
    void idbDelete('kv', 'ai:pending-draft');
    get().logLine('info', 'Approved AI draft and applied it as the main scene');
  },

  rejectDraft: () => {
    if (!get().draft) return;
    set({ draft: null });
    void idbDelete('kv', 'ai:pending-draft');
    get().logLine('warn', 'Rejected AI draft; the original scene remains active');
  },

  /**
   * Full pipeline. With `approve` the user has already accepted the program, so
   * the execution phase runs immediately.
   */
  send: async (text, ctx, options = {}) => {
    const message = text.trim();
    if (!message || get().busy) return;
    abort = false;
    const now = Date.now();

    set((s) => ({
      busy: true,
      phase: 'understanding',
      progress: 4,
      statusText: 'Understanding the request…',
      callResults: [],
      pending: null,
      messages: [...s.messages, { id: uid(), role: 'user', text: message, at: now }],
    }));
    get().logLine('info', `Request: ${message.slice(0, 120)}`);

    try {
      if (!get().serverOnline) await get().refresh();
      if (!get().serverOnline) {
        throw new AIError('AI server offline. Start it with `npm run ai:server` (or run `npm run dev:full`).', { code: 'offline' });
      }

      // 1. normalise (Bangla / Banglish → English), cheap and cached.
      let english = message;
      let translated: { english: string; language: string } | undefined;
      try {
        const intent = await aiClient.normalise(message);
        if (intent.english && intent.english !== message) {
          english = intent.english;
          translated = { english: intent.english, language: intent.language };
        }
      } catch (err) {
        get().logLine('warn', `Intent normalisation skipped: ${friendly(err)}`);
      }
      if (abort) throw new Error('cancelled');

      // 2. plan (Gemini, with the viewport screenshot for visual understanding).
      set({ phase: 'planning', progress: 18, statusText: 'Gemini is planning…' });
      const screenshot = ctx.screenshot();
      const digest = ctx.digest() as never;
      const plan = await withRetry(
        () =>
          aiClient.plan({
            message: english,
            scene: digest,
            screenshot: get().autoVisualReview ? screenshot : null,
            history: get().history,
          }),
        (wait, attempt) => {
          set({ statusText: `Providers busy — retrying in ${Math.round(wait / 1000)}s (${attempt})` });
          get().logLine('warn', `Rate limited, waiting ${Math.round(wait / 1000)}s before retry`);
        },
      );
      if (abort) throw new Error('cancelled');
      get().logLine('info', `Plan from ${plan.provider}/${plan.model}: ${plan.steps.length} steps`);

      // 3. implement (Groq codegen).
      set({ phase: 'implementing', progress: 38, statusText: 'Groq is writing the program…' });
      const program = await withRetry(() => aiClient.implement({ message: english, plan, scene: digest }), (wait) => {
        set({ statusText: `Providers busy — retrying in ${Math.round(wait / 1000)}s` });
      });
      if (abort) throw new Error('cancelled');
      get().logLine('info', `Program from ${program.provider}/${program.model}: ${program.calls.length} calls${program.repaired ? ' (repaired by Cohere)' : ''}`);

      // 4. independent review (OpenRouter).
      set({ phase: 'reviewing', progress: 56, statusText: 'OpenRouter is reviewing…' });
      let review: ReviewResult | undefined;
      try {
        review = await aiClient.review({ message: english, program, scene: digest });
        get().logLine(review.verdict === 'approve' ? 'info' : 'warn', `Review (${review.provider}): ${review.verdict} · ${review.issues.length} issue(s)`);
      } catch (err) {
        get().logLine('warn', `Review unavailable: ${friendly(err)}`);
      }
      if (abort) throw new Error('cancelled');

      const destructive = program.calls.filter((c) => /delete|export/.test(c.tool));
      const needsApproval = destructive.length > 0 || plan.needsApproval || (get().settings?.requireApprovalForDestructive ?? true) && destructive.length > 0;

      const assistant: ChatMessage = {
        id: uid(),
        role: 'assistant',
        text: plan.understanding,
        at: Date.now(),
        plan,
        program,
        review,
        translated,
      };

      if (needsApproval && !options.approve) {
        set((s) => ({
          messages: [...s.messages, assistant],
          pending: { calls: program.calls, program, message },
          phase: 'awaiting-approval',
          progress: 62,
          statusText: 'Waiting for your approval to run destructive steps',
          busy: false,
        }));
        return;
      }

      await executeAndVerify(set, get, { message, english, plan, program, review, assistant, ctx, approvedAll: options.approve === true });
    } catch (err) {
      const messageText = friendly(err);
      set((s) => ({
        busy: false,
        phase: abort ? 'cancelled' : 'error',
        progress: 0,
        statusText: messageText,
        messages: [...s.messages, { id: uid(), role: 'assistant', text: 'The run stopped.', at: Date.now(), error: messageText }],
      }));
      get().logLine('error', messageText);
    }
  },

  submit: async (text, ctx) => {
    await get().send(text, ctx);
  },

  approvePlan: async (ctx) => {
    const pending = get().pending;
    if (!pending) return;
    set({ pending: null, busy: true });
    try {
      get().logLine('info', 'User approved the destructive steps');
      const last = [...get().messages].reverse().find((m) => m.role === 'assistant' && m.program);
      const plan: PlanResult = last?.plan ?? {
        understanding: pending.message, language: 'en', steps: [], risks: [], needsApproval: false, provider: 'user', model: '-',
      };
      await executeAndVerify(set, get, {
        message: pending.message,
        english: pending.message,
        plan,
        program: pending.program,
        review: last?.review,
        assistant: last ?? { id: uid(), role: 'assistant', text: plan.understanding, at: Date.now() },
        ctx,
        approvedAll: true,
      });
    } catch (err) {
      set({ phase: 'error', busy: false, statusText: friendly(err) });
      get().logLine('error', friendly(err));
    }
  },
}));

// Restore an unapproved candidate after refresh; never apply it automatically.
void idbGet<{ key: string; value: AIState['draft'] }>('kv', 'ai:pending-draft').then((record) => {
  if (record?.value) useAI.setState((state) => state.draft ? state : { draft: record.value });
}).catch(() => undefined);

/** Shared execution + verification tail of the pipeline. */
async function executeAndVerify(
  set: (partial: Partial<AIState> | ((s: AIState) => Partial<AIState>)) => void,
  get: () => AIState,
  input: {
    message: string;
    english: string;
    plan: PlanResult;
    program: Program;
    review?: ReviewResult;
    assistant: ChatMessage;
    ctx: RunnerContext;
    approvedAll: boolean;
  },
) {
  const { message, english, plan, program, review, assistant, ctx } = input;

  // Pre-run document, kept for the deterministic verification below.
  const preRunDoc = ctx.snapshotDoc();

  // Safety: snapshot before writing so the user can always roll back.
  const writes = program.calls.some((c) => !/inspect|find|select|screenshot|versions|frame|play|stop|undo/.test(c.tool));
  let snapshotLabel: string | null = null;
  if (writes) {
    set({ phase: 'executing', progress: 60, statusText: 'Saving a restore point…' });
    snapshotLabel = await ctx.snapshot();
    if (snapshotLabel) get().logLine('info', `Restore point saved: ${snapshotLabel}`);
  }

  set({ phase: 'executing', progress: 62, statusText: 'Applying changes to the engine…', currentCall: null });
  // approvedAll means the user explicitly accepted the destructive steps.
  const approved = new Set<string>(input.approvedAll ? ['*'] : []);
  const run = await ctx.execute(program.calls, approved, (i, r) => {
    set((s) => ({
      callResults: [...s.callResults, r],
      currentCall: r.ok ? null : `${r.tool}: ${r.error ?? ''}`,
      progress: 62 + Math.round(((i + 1) / Math.max(1, program.calls.length)) * 28),
    }));
    if (!r.ok) get().logLine('warn', `${r.tool} failed: ${r.error}`);
  });
  get().logLine('info', `Executed ${run.results.filter((r) => r.ok).length}/${program.calls.length} calls in ${run.durationMs} ms`);
  // Captured *before* the calls ran (ctx.snapshotDoc holds the pre-run copy).
  const docBefore = preRunDoc;

  // Verification (did it satisfy the request?) + optional visual review.
  let verify: VerifyResult | undefined;
  if (get().serverOnline) {
    set({ phase: 'verifying', progress: 92, statusText: 'Gemini is verifying the result…' });
    try {
      const reviewer = await aiClient.verify({ message: english, scene: ctx.digest() as never, execution: run, plan });
      // Mechanics first, opinion second: a reviewer cannot certify an empty node
      // as a delivered tree (that happened in a real run).
      verify = mergeVerification(reviewer, mechanicalChecks(english, useEditor.getState().doc, docBefore));
      get().logLine(verify.satisfied ? 'info' : 'warn', `Verification: ${verify.satisfied ? 'satisfied' : 'incomplete'}${verify.score !== null ? ` · ${verify.score}/100` : ''}`);
    } catch (err) {
      get().logLine('warn', `Verification skipped: ${friendly(err)}`);
    }
  }
  let visual: ChatMessage['visual'];
  if (get().autoVisualReview) {
    const shot = ctx.screenshot();
    if (shot) {
      try {
        const v = await aiClient.visual({ message: english, screenshot: shot });
        if (v.unavailable) {
          get().logLine('warn', 'Visual review skipped: vision model unavailable');
        } else {
          visual = { score: v.score, issues: v.issues, suggestions: v.suggestions };
          get().logLine('info', `Visual review: ${v.score ?? '—'}/100 · ${v.issues.length} issue(s)`);
        }
      } catch (err) {
        get().logLine('warn', `Visual review skipped: ${friendly(err)}`);
      }
    }
  }

  // Keep every successful write as a reviewable candidate. The scene is restored
  // immediately, so agents never silently replace the user's main document.
  const afterDoc = writes ? structuredClone(useEditor.getState().doc) : null;
  const beforeDoc = writes && preRunDoc ? structuredClone(preRunDoc) : null;
  if (afterDoc && beforeDoc) useEditor.getState().resetDocument(beforeDoc);
  const pendingDraft = afterDoc && beforeDoc ? { before: beforeDoc, after: afterDoc, createdAt: Date.now(), summary: program.summary || message } : null;
  if (pendingDraft) void idbPut('kv', { key: 'ai:pending-draft', value: pendingDraft });

  set((s) => ({
    busy: false,
    phase: 'done',
    draft: pendingDraft ?? s.draft,
    progress: 100,
    statusText: run.failed.length ? `Done with ${run.failed.length} failed step(s)` : 'Done',
    currentCall: null,
    lastRun: run,
    history: [...s.history, { message, summary: program.summary }].slice(-12),
    messages: [
      ...s.messages,
      {
        ...assistant,
        review,
        program,
        run,
        verify,
        visual,
        text: plan.understanding,
      },
    ],
  }));
}
