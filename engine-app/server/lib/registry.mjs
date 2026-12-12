/**
 * Provider registry: configuration, model catalogues and health checks.
 *
 * There is deliberately no automatic escalation to a paid model. Each provider
 * has a `cost: 'free' | 'paid'` model list; a request for a paid model on a
 * provider that has a free tier requires `allowPaid: true` in the settings,
 * which the user toggles in the AI Settings panel.
 */
import { ADAPTERS, ProviderError } from './providers.mjs';

const env = process.env;

export const PROVIDER_META = {
  gemini: {
    label: 'Gemini',
    role: 'analysis & planning',
    docs: 'https://ai.google.dev/gemini-api/docs',
    keyEnv: 'GEMINI_API_KEY',
    freePrompt: 'Free tier: rate-limited per minute/day. Vision supported.',
  },
  groq: {
    label: 'Groq',
    role: 'fast development & codegen',
    docs: 'https://console.groq.com/docs',
    keyEnv: 'GROQ_API_KEY',
    freePrompt: 'Free tier with generous daily token limits.',
  },
  openrouter: {
    label: 'OpenRouter',
    role: 'review & alternatives',
    docs: 'https://openrouter.ai/docs',
    keyEnv: 'OPENROUTER_API_KEY',
    freePrompt: 'Only :free slugs are used unless paid models are allowed.',
  },
  cohere: {
    label: 'Cohere',
    role: 'structuring & multilingual',
    docs: 'https://docs.cohere.com',
    keyEnv: 'COHERE_API_KEY',
    freePrompt: 'Trial key: limited monthly calls.',
  },
};

/** Model catalogue shown in AI Settings. `free: false` requires allowPaid. */
export const MODELS = {
  gemini: [
    { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (preview)', free: true, vision: true },
    // Free-tier quota is counted *per model*, so these are real alternates when
    // the default slug has spent its daily budget.
    { id: 'gemini-flash-lite-latest', label: 'Gemini Flash Lite (latest)', free: true, vision: true },
    { id: 'gemini-flash-latest', label: 'Gemini Flash (latest)', free: true, vision: true },
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', free: true, vision: true },
    { id: 'gemini-3.1-flash-image', label: 'Gemini 3.1 Flash Image', free: false, vision: true },
  ],
  groq: [
    { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (Groq)', free: true },
    { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B (Groq)', free: true },
    { id: 'moonshotai/kimi-k2-instruct-0905', label: 'Kimi K2 Instruct', free: true },
  ],
  openrouter: [
    { id: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B (:free)', free: true },
    { id: 'nvidia/nemotron-3.5-lightning:free', label: 'Nemotron 3.5 Lightning (:free)', free: true },
    { id: 'openai/gpt-4o-mini', label: 'GPT-4o mini (paid)', free: false },
    { id: 'anthropic/claude-3.7-sonnet', label: 'Claude 3.7 Sonnet (paid)', free: false },
  ],
  cohere: [
    { id: 'command-a-03-2025', label: 'Command A', free: true },
    { id: 'command-r7b-12-2024', label: 'Command R7B', free: true },
    { id: 'command-a-reasoning-08-2025', label: 'Command A Reasoning', free: true },
  ],
};

const DEFAULTS = {
  gemini: env.GEMINI_MODEL || 'gemini-3-flash-preview',
  groq: env.GROQ_MODEL || 'openai/gpt-oss-120b',
  openrouter: env.OPENROUTER_MODEL || 'openai/gpt-4o-mini',
  cohere: env.COHERE_MODEL || 'command-a-03-2025',
};

/** Runtime settings — mutated by POST /api/ai/settings, in memory only. */
export const settings = {
  enabled: { gemini: true, groq: true, openrouter: false, cohere: true },
  models: { ...DEFAULTS },
  allowPaid: false,
  allowFallback: true,
  requireApprovalForDestructive: true,
  maxParallelTasks: 3,
  requestTimeoutMs: 120_000,
  cacheTtlMs: 10 * 60 * 1000,
  /**
   * OpenRouter enforces a zero-data-retention policy that most of its free
   * endpoints do not satisfy ("ZDR violation"), so its default is the cheapest
   * paid model — disabled until the user turns it on in AI Settings.
   */
  openrouterConsent: false,
};

/**
 * Cooldowns keep the orchestrator from hammering a provider that just told us it
 * is rate limited / out of quota / down. They are short, and a success clears
 * them, so a transient 503 costs one retry, not a whole run.
 */
const cooldowns = { gemini: 0, groq: 0, openrouter: 0, cohere: 0 };

export function coolingDown(provider) {
  const until = cooldowns[provider] ?? 0;
  return until > Date.now();
}

export function cooldownLeft(provider) {
  return Math.max(0, (cooldowns[provider] ?? 0) - Date.now());
}

function markCooldown(provider, ms) {
  cooldowns[provider] = Date.now() + ms;
}

const COOLDOWN_MS = {
  'quota': 60_000,
  'rate-limit': 30_000,
  'auth': 10 * 60_000,
  'unavailable': 8_000,
};

/** Per-provider runtime statistics (reset on restart). */
export const stats = {
  gemini: blank(), groq: blank(), openrouter: blank(), cohere: blank(),
};

function blank() {
  return { calls: 0, failures: 0, lastError: null, lastLatencyMs: null, lastCallAt: null, tokens: 0, ok: null };
}

export function keyFor(provider) {
  const meta = PROVIDER_META[provider];
  if (!meta) return '';
  return (env[meta.keyEnv] ?? '').trim();
}

export function isConfigured(provider) {
  return Boolean(keyFor(provider));
}

export function modelFor(provider, requested) {
  const list = MODELS[provider] ?? [];
  const allowed = list.filter((m) => m.free || settings.allowPaid);
  if (requested) {
    const hit = allowed.find((m) => m.id === requested);
    if (!hit) {
      if (list.some((m) => m.id === requested)) {
        throw new ProviderError(
          `${requested} is a paid model and paid fallbacks are disabled. Enable "Allow paid models" in AI Settings first.`,
          { provider, code: 'paid-blocked' },
        );
      }
      // Unknown model → use the configured default rather than failing hard.
    } else {
      return hit.id;
    }
  }
  const def = settings.models[provider];
  // Stick to the user's configured model when it is still usable. A model that
  // just failed is skipped here, so the next call in the same minute rotates
  // instead of repeating the same failure.
  if (allowed.some((m) => m.id === def) && !(cooldowns[`${provider}:${def}`] > Date.now())) return def;
  const fresh = allowed.filter((m) => !(cooldowns[`${provider}:${m.id}`] > Date.now()));
  return (fresh[0] ?? allowed[0])?.id ?? def;
}

/** Ordered fallback chain: primary first, then other enabled providers. */
export function fallbackChain(primary, capability = 'text') {
  const order = [];
  if (primary && settings.enabled[primary] && isConfigured(primary)) order.push(primary);
  if (settings.allowFallback) {
    // Role-aware order: the reviewer is normally OpenRouter, so when it is
    // unavailable the next independent perspective comes from a *different*
    // vendor than the writer (Cohere) rather than the writer itself.
    const perRole = {
      gemini: ['groq', 'cohere', 'openrouter'],
      groq: ['gemini', 'cohere', 'openrouter'],
      cohere: ['groq', 'gemini', 'openrouter'],
      openrouter: ['cohere', 'gemini', 'groq'],
    };
    for (const p of perRole[primary] ?? ['gemini', 'groq', 'cohere', 'openrouter']) {
      if (order.includes(p)) continue;
      if (!settings.enabled[p] || !isConfigured(p)) continue;
      if (capability === 'vision' && !MODELS[p]?.some((m) => m.vision)) continue;
      // Never route around a provider that is cooling down after a quota/auth
      // error — the retry would waste another round trip and still fail.
      if (coolingDown(p)) continue;
      order.push(p);
    }
  }
  return order;
}

/**
 * Single entry point used by the orchestrator: resolves the model, calls the
 * provider, records stats, and walks the fallback chain on retryable errors.
 *
 * Two levels of resilience, both cheap:
 *   1. inside a provider — rotate through its free models, because free-tier
 *      quota is per model and a 503 is usually specific to one slug;
 *   2. across providers — the role-aware fallback chain, which skips providers
 *      that are cooling down after a hard rate limit.
 */
export async function complete(provider, opts = {}) {
  const chain = opts.disableFallback ? (isConfigured(provider) && settings.enabled[provider] ? [provider] : []) : fallbackChain(provider, opts.capability);
  if (!chain.length) {
    throw new ProviderError(
      `No ${opts.capability === 'vision' ? 'vision-capable ' : ''}AI provider is enabled and configured for "${provider}".`,
      { provider, code: 'no-provider' },
    );
  }
  const attempts = [];
  const needsVision = opts.capability === 'vision';

  for (const p of chain) {
    const primary = modelFor(p, p === provider ? opts.model : undefined);
    const catalogue = (MODELS[p] ?? []).filter((m) => m.free && (!needsVision || m.vision));
    // Configured model first, then the other free models of the same provider.
    const queue = [primary, ...catalogue.map((m) => m.id).filter((id) => id !== primary)];
    const tried = queue.slice(0, opts.disableFallback && !opts.rotateModels ? 1 : 3);
    let quotaHit = false;
    let lastError = null;

    for (const model of tried) {
      try {
        const result = await ADAPTERS[p]({ ...opts, apiKey: keyFor(p), model });
        const s = stats[p];
        cooldowns[p] = 0;
        s.calls++;
        s.lastLatencyMs = result.latencyMs;
        s.lastCallAt = Date.now();
        s.ok = true;
        s.lastError = null;
        const tokens = result.usage?.total_tokens ?? result.usage?.totalTokens ?? result.usage?.tokens?.input_tokens ?? 0;
        if (typeof tokens === 'number') s.tokens += tokens;
        return { ...result, requestedProvider: provider, fallback: p !== provider, attempts };
      } catch (err) {
        const e = err instanceof ProviderError ? err : new ProviderError(String(err?.message ?? err), { provider: p });
        lastError = e;
        quotaHit = quotaHit || /quota|exceeded/i.test(e.message);
        const s = stats[p];
        s.calls++;
        s.failures++;
        s.ok = false;
        s.lastError = { message: e.message, at: Date.now(), status: e.status, code: e.code };
        attempts.push({ provider: p, model, error: e.message, retryable: e.retryable, status: e.status });
        // Remember the bad model for 2 minutes so the *next* request starts on a
        // model that has not just failed (per-model quota is the common case).
        const modelKind = /quota|exceeded/i.test(e.message)
          ? 120_000
          : e.status >= 500 || /high demand|overloaded/i.test(e.message)
            ? 60_000
            : /429|rate/i.test(e.message)
              ? 60_000
              : 0;
        if (modelKind) cooldowns[`${p}:${model}`] = Date.now() + modelKind;
        if (!e.retryable) throw e; // bad key / bad request / paid model blocked
        // Move to the next model of this provider. Rate limits and 5xx are
        // model-specific often enough that this is usually the whole fix.
      }
    }

    if (lastError) {
      // Only cool the provider down when every model we were willing to try failed.
      if (quotaHit) markCooldown(p, COOLDOWN_MS.quota);
      else if (/429|rate/i.test(lastError.message)) markCooldown(p, COOLDOWN_MS['rate-limit']);
      else if (lastError.status >= 500) markCooldown(p, COOLDOWN_MS.unavailable);
    }
  }

  const first = attempts[0];
  const soonest = Math.min(
    ...Object.keys(cooldowns)
      .filter((k) => !k.includes(':') && cooldownLeft(k) > 0)
      .map((k) => cooldownLeft(k)),
    Number.POSITIVE_INFINITY,
  );
  const limited = Number.isFinite(soonest);
  const err = new ProviderError(
    limited
      ? `Every AI provider is busy or out of free quota right now. Retry in ${Math.ceil(soonest / 1000)} s.`
      : `All providers failed. ${first ? `${first.provider}: ${first.error}` : ''}`,
    { provider, code: limited ? 'rate-limited' : 'all-failed', retryable: true },
  );
  err.retryAfterMs = limited ? soonest : 2000;
  err.attempts = attempts;
  throw err;
}

/** Cheap liveness probe: one tiny completion per provider. */
export async function testProvider(provider) {
  const started = Date.now();
  if (!isConfigured(provider)) {
    return { provider, ok: false, error: `${PROVIDER_META[provider].keyEnv} is not set on the server`, latencyMs: 0 };
  }
  try {
    const res = await complete(provider, {
      prompt: 'Reply with the single word: pong',
      // Reasoning models spend tokens before emitting text, so keep a real budget.
      maxTokens: 512,
      temperature: 0,
      disableFallback: true,
    });
    return {
      provider,
      ok: true,
      model: res.model,
      configuredModel: settings.models[provider],
      note: res.model !== settings.models[provider] ? `${settings.models[provider]} is limited right now — answered with ${res.model}` : undefined,
      latencyMs: Date.now() - started,
      reply: res.text.slice(0, 40),
      usage: res.usage,
    };
  } catch (err) {
    // The configured model may simply be out of quota; is another free model of
    // the same provider usable? That distinction matters in the UI.
    try {
      const res = await complete(provider, {
        prompt: 'Reply with the single word: pong',
        maxTokens: 512,
        temperature: 0,
        disableFallback: true,
        rotateModels: true,
      });
      return {
        provider,
        ok: true,
        model: res.model,
        configuredModel: settings.models[provider],
        note: `${settings.models[provider]} failed (${err.message.slice(0, 80)}) — ${res.model} works`,
        latencyMs: Date.now() - started,
        reply: res.text.slice(0, 40),
      };
    } catch {
      return { provider, ok: false, error: err.message, latencyMs: Date.now() - started };
    }
  }
}

export function publicStatus() {
  return Object.keys(PROVIDER_META).map((p) => ({
    id: p,
    ...PROVIDER_META[p],
    configured: isConfigured(p),
    cooldownMs: cooldownLeft(p),
    enabled: settings.enabled[p],
    model: settings.models[p],
    models: MODELS[p],
    status: !isConfigured(p) ? 'unconfigured' : !settings.enabled[p] ? 'disabled' : stats[p].ok === false ? 'error' : stats[p].calls > 0 ? 'ok' : 'idle',
    stats: stats[p],
  }));
}
