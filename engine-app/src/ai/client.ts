/**
 * Typed client for the NEXO AI server (/api/ai/*).
 *
 * The keys live on the server; this module only ever sends prompts, scene
 * digests and screenshots, and receives results. Every call has a timeout and a
 * structured error so the UI can show provider-specific failures.
 */
import type { SceneDigest } from './digest';
import type { VisionScenePlan } from '../engine/photo/sceneFromPhoto';

const BASE = '/api/ai';

export class AIError extends Error {
  provider?: string;
  code?: string;
  retryable: boolean;
  status: number;
  retryAfterMs: number | null;
  constructor(message: string, opts: { provider?: string; code?: string; retryable?: boolean; status?: number; retryAfterMs?: number | null } = {}) {
    super(message);
    this.name = 'AIError';
    this.provider = opts.provider;
    this.code = opts.code;
    this.retryable = opts.retryable ?? false;
    this.status = opts.status ?? 0;
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 180_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  } catch (err) {
    clearTimeout(timer);
    const aborted = (err as Error)?.name === 'AbortError';
    throw new AIError(
      aborted ? 'The AI request timed out.' : 'AI server unreachable. Start it with `npm run ai:server` (or `npm run dev:full`).',
      { retryable: true, code: aborted ? 'timeout' : 'offline' },
    );
  }
  clearTimeout(timer);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  if (!res.status || res.status >= 400) {
    const b = body as { error?: string; provider?: string; code?: string; retryable?: boolean; retryAfterMs?: number | null };
    throw new AIError(b?.error ?? `AI request failed (${res.status})`, {
      provider: b?.provider,
      code: b?.code,
      retryable: b?.retryable,
      status: res.status ?? 0,
      retryAfterMs: b?.retryAfterMs ?? null,
    });
  }
  return body as T;
}

// --- types -----------------------------------------------------------------

export interface ProviderStatus {
  id: 'gemini' | 'groq' | 'openrouter' | 'cohere';
  label: string;
  role: string;
  configured: boolean;
  /** Time left on a quota/rate cooldown, in ms (0 = healthy). */
  cooldownMs?: number;
  enabled: boolean;
  model: string;
  models: { id: string; label: string; free: boolean; vision?: boolean }[];
  status: 'unconfigured' | 'disabled' | 'error' | 'ok' | 'idle';
  stats: {
    calls: number;
    failures: number;
    lastError: { message: string; at: number } | null;
    lastLatencyMs: number | null;
    lastCallAt: number | null;
    tokens: number;
    ok: boolean | null;
  };
  docs: string;
  freePrompt: string;
}

export interface AISettings {
  enabled: Record<string, boolean>;
  models: Record<string, string>;
  allowPaid: boolean;
  allowFallback: boolean;
  requireApprovalForDestructive: boolean;
  maxParallelTasks: number;
  /** User consent for OpenRouter's paid reviewer (free endpoints are ZDR-blocked). */
  openrouterConsent: boolean;
}

export interface PlanStep {
  id: string;
  goal: string;
  owner?: string;
  kind?: string;
  notes?: string;
}

export interface PlanResult {
  understanding: string;
  language: string;
  steps: PlanStep[];
  risks: string[];
  needsApproval: boolean;
  provider: string;
  model: string;
  latencyMs?: number;
  cached?: boolean;
}

export interface ToolCall {
  id?: string;
  tool: string;
  args: Record<string, unknown>;
  why?: string;
}

export interface Program {
  calls: ToolCall[];
  summary: string;
  provider: string;
  model: string;
  cached?: boolean;
  repaired?: boolean;
  validationProblems?: string[];
}

export interface ReviewResult {
  verdict: 'approve' | 'changes' | 'unavailable';
  issues: { step?: string; severity?: 'error' | 'warn'; problem: string; fix?: string }[];
  notes: string;
  provider: string;
  model: string;
}

export interface VerifyResult {
  satisfied: boolean;
  score: number | null;
  missing: string[];
  next: string[];
  provider: string;
  /** Deterministic checks run in the browser (see ai/verifyScene.ts). */
  checks?: { label: string; ok: boolean; detail: string }[];
}

// --- API -------------------------------------------------------------------

export const aiClient = {
  health: () => request<{ ok: boolean; providers: Record<string, boolean>; settings: AISettings }>('/health', {}, 8000),

  providers: () => request<{ providers: ProviderStatus[]; settings: AISettings }>('/providers', {}, 10_000),

  test: (id: string) =>
    request<{ provider: string; ok: boolean; error?: string; model?: string; configuredModel?: string; note?: string; latencyMs: number; reply?: string }>(`/providers/${id}/test`, { method: 'POST', body: '{}' }, 120_000),

  settings: (patch: Partial<AISettings>) => request<{ ok: boolean; settings: AISettings }>('/settings', { method: 'POST', body: JSON.stringify(patch) }, 10_000),

  normalise: (message: string, provider?: string) =>
    request<{ english: string; language: string; intent: string; provider: string }>('/normalise', { method: 'POST', body: JSON.stringify({ message, provider }) }, 60_000),

  plan: (input: { message: string; scene: SceneDigest; screenshot?: string | null; history?: unknown[]; provider?: string }) =>
    request<PlanResult>('/plan', { method: 'POST', body: JSON.stringify(input) }, 180_000),

  implement: (input: { message: string; plan: PlanResult; scene: SceneDigest; provider?: string }) =>
    request<Program>('/implement', { method: 'POST', body: JSON.stringify(input) }, 180_000),

  review: (input: { message: string; program: Program; scene: SceneDigest; provider?: string }) =>
    request<ReviewResult>('/review', { method: 'POST', body: JSON.stringify(input) }, 120_000),

  repair: (input: { message: string; calls: ToolCall[]; problems: string[]; provider?: string }) =>
    request<{ calls: ToolCall[]; summary: string; provider: string; model: string }>('/repair', { method: 'POST', body: JSON.stringify(input) }, 120_000),

  verify: (input: { message: string; scene: SceneDigest; execution: unknown; plan: PlanResult }) =>
    request<VerifyResult>('/verify', { method: 'POST', body: JSON.stringify(input) }, 120_000),

  visual: (input: { message: string; screenshot: string }) =>
    request<{ score: number | null; issues: string[]; suggestions: string[]; provider?: string; unavailable?: boolean; reason?: string }>('/visual', { method: 'POST', body: JSON.stringify(input) }, 120_000),

  blenderStatus: () =>
    request<{
      ok: boolean;
      blender?: string;
      python?: string;
      engine?: string;
      templates?: string[];
      outputDir?: string;
      error?: string;
      hint?: string;
    }>('/blender/status', {}, 60_000),

  blenderBuild: (input: { template?: string; name?: string; objects?: unknown[] }) =>
    request<{
      ok: boolean;
      file: string;
      url: string;
      bytes: number;
      objects: number;
      triangles: number;
      blender: string;
      ms: number;
      error?: string;
    }>('/blender/build', { method: 'POST', body: JSON.stringify(input) }, 180_000),

  /** Reads a reference photo and returns the lighting/ground/props plan. */
  sceneFromImage: (input: { image: string; request?: string; provider?: string }) =>
    request<VisionScenePlan & { provider: string; model: string; latencyMs: number }>(
      '/scene-from-image',
      { method: 'POST', body: JSON.stringify(input) },
      180_000,
    ),

  pipeline: (input: { message: string; scene: SceneDigest; screenshot?: string | null }) =>
    request<{ intent: unknown; plan: PlanResult; program: Program; validationProblems: string[]; review: ReviewResult }>('/pipeline', { method: 'POST', body: JSON.stringify(input) }, 240_000),
};
