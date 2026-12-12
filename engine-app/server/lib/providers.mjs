/**
 * Provider adapters — Gemini, Groq, OpenRouter, Cohere.
 *
 * Server-side only. API keys are read from the environment and never leave this
 * process: the browser talks to /api/ai/* and receives results, never secrets.
 *
 * Every adapter normalises to the same shape:
 *   { text, model, latencyMs, usage, provider }
 * and raises a typed ProviderError with a retryable flag so the orchestrator can
 * fall back deterministically (rate limit → try next provider, auth error → do
 * not retry).
 */

export class ProviderError extends Error {
  constructor(message, { provider, status = 0, retryable = false, code = '' } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}

const TIMEOUT_MS = 120_000;

async function postJson(url, headers, body, provider) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const aborted = err?.name === 'AbortError';
    throw new ProviderError(
      aborted ? `${provider} timed out after ${TIMEOUT_MS / 1000}s` : `${provider} network error: ${err.message}`,
      { provider, retryable: true, code: aborted ? 'timeout' : 'network' },
    );
  }
  clearTimeout(timer);
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text.slice(0, 400) };
  }
  if (!res.ok) {
    const msg = parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? res.statusText;
    const retryable = res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504;
    throw new ProviderError(`${provider} ${res.status}: ${String(msg).slice(0, 300)}`, {
      provider,
      status: res.status,
      retryable,
      code: parsed?.error?.code ?? parsed?.code ?? '',
    });
  }
  return parsed;
}

/** Extracts the first JSON object/array from a model reply (handles ```json fences). */
export function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start < 0) return null;
  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(candidate.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Gemini — planning, vision, scene analysis
// ---------------------------------------------------------------------------

export async function callGemini({ apiKey, model, system, prompt, images = [], json = false, temperature = 0.4, maxTokens = 4096 }) {
  if (!apiKey) throw new ProviderError('Gemini is not configured', { provider: 'gemini', code: 'unconfigured', retryable: false });
  const parts = [{ text: prompt }];
  for (const img of images.slice(0, 4)) {
    const m = /^data:(image\/[a-z+]+);base64,(.*)$/i.exec(img);
    if (m) parts.push({ inline_data: { mime_type: m[1], data: m[2] } });
  }
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens,
      ...(json ? { responseMimeType: 'application/json' } : {}),
    },
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
  };
  const started = Date.now();
  const data = await postJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': apiKey },
    body,
    'gemini',
  );
  const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim();
  if (!text) throw new ProviderError('gemini returned an empty completion (possibly blocked by safety filters)', { provider: 'gemini', retryable: true });
  return {
    text,
    model,
    provider: 'gemini',
    latencyMs: Date.now() - started,
    usage: data.usageMetadata ?? null,
  };
}

// ---------------------------------------------------------------------------
// Groq — fast code generation
// ---------------------------------------------------------------------------

export async function callGroq({ apiKey, model, system, prompt, json = false, temperature = 0.2, maxTokens = 4096 }) {
  if (!apiKey) throw new ProviderError('Groq is not configured', { provider: 'groq', code: 'unconfigured' });
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });
  const started = Date.now();
  const data = await postJson(
    'https://api.groq.com/openai/v1/chat/completions',
    { Authorization: `Bearer ${apiKey}` },
    {
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    },
    'groq',
  );
  const text = data.choices?.[0]?.message?.content?.trim() ?? '';
  if (!text) throw new ProviderError('groq returned an empty completion', { provider: 'groq', retryable: true });
  return { text, model, provider: 'groq', latencyMs: Date.now() - started, usage: data.usage ?? null };
}

// ---------------------------------------------------------------------------
// OpenRouter — review / alternative implementations
// ---------------------------------------------------------------------------

export async function callOpenRouter({ apiKey, model, system, prompt, json = false, temperature = 0.2, maxTokens = 4096, appUrl = 'http://localhost:5173' }) {
  if (!apiKey) throw new ProviderError('OpenRouter is not configured', { provider: 'openrouter', code: 'unconfigured' });
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });
  const started = Date.now();
  const data = await postJson(
    'https://openrouter.ai/api/v1/chat/completions',
    { Authorization: `Bearer ${apiKey}`, 'HTTP-Referer': appUrl, 'X-Title': 'NEXO Engine' },
    {
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    },
    'openrouter',
  );
  if (data.error) {
    throw new ProviderError(`openrouter: ${data.error.message ?? 'unknown error'}`, { provider: 'openrouter', retryable: true });
  }
  const text = data.choices?.[0]?.message?.content?.trim() ?? '';
  if (!text) throw new ProviderError('openrouter returned an empty completion', { provider: 'openrouter', retryable: true });
  return { text, model, provider: 'openrouter', latencyMs: Date.now() - started, usage: data.usage ?? null };
}

// ---------------------------------------------------------------------------
// Cohere — tool/JSON structuring, second opinion, multilingual
// ---------------------------------------------------------------------------

export async function callCohere({ apiKey, model, system, prompt, json = false, temperature = 0.2, maxTokens = 4096 }) {
  if (!apiKey) throw new ProviderError('Cohere is not configured', { provider: 'cohere', code: 'unconfigured' });
  const minutes = Math.max(1, Math.ceil(maxTokens / 500));
  const body = {
    model,
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: prompt },
    ],
    temperature,
    max_tokens: maxTokens,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  };
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch('https://api.cohere.com/v2/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Client-Name': 'nexo-engine',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    throw new ProviderError(`cohere network error: ${err.message}`, { provider: 'cohere', retryable: true });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 400) };
  }
  if (!res.ok) {
    throw new ProviderError(`cohere ${res.status}: ${String(data?.message ?? JSON.stringify(data)).slice(0, 300)}`, {
      provider: 'cohere',
      status: res.status,
      retryable: res.status === 429 || res.status >= 500,
    });
  }
  const content = (data.message?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
  if (!content) throw new ProviderError('cohere returned an empty completion', { provider: 'cohere', retryable: true });
  void minutes;
  return {
    text: content,
    model,
    provider: 'cohere',
    latencyMs: Date.now() - started,
    usage: data.usage?.tokens ?? null,
  };
}

export const ADAPTERS = { gemini: callGemini, groq: callGroq, openrouter: callOpenRouter, cohere: callCohere };
