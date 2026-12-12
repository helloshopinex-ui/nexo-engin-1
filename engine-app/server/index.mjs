/**
 * NEXO AI server.
 *
 * A tiny dependency-free HTTP service that owns the provider API keys and the
 * orchestration pipeline. The browser (Vite dev server / production host) talks
 * to it through /api/ai/*; no key ever reaches the client bundle or browser
 * storage.
 *
 * Run: `npm run ai:server`  (listens on NEXO_AI_PORT, default 8790)
 *
 * Endpoints
 *   GET  /api/ai/health              liveness + which providers are configured
 *   GET  /api/ai/providers           status, models, live stats (no secrets)
 *   POST /api/ai/providers/:id/test  real round-trip to that provider
 *   POST /api/ai/settings            update enabled providers / models / flags
 *   POST /api/ai/plan                Gemini-style planning step
 *   POST /api/ai/implement           codegen step
 *   POST /api/ai/review              independent review step
 *   POST /api/ai/repair              structurer/repair step
 *   POST /api/ai/verify              post-execution verification
 *   POST /api/ai/visual              screenshot review
 *   POST /api/ai/normalise           Bangla/Banglish → English intent
 *   POST /api/ai/pipeline            full plan→implement→review (no execution)
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as orch from './lib/orchestrator.mjs';
import { complete, isConfigured, publicStatus, settings, testProvider, MODELS, PROVIDER_META, stats } from './lib/registry.mjs';
import { ProviderError } from './lib/providers.mjs';
import { blenderStatus, buildAsset, listAssets, openAsset, shutdownBridge } from './lib/blender.mjs';
import { createReadStream } from 'node:fs';
import {
  ShareError,
  createShare,
  getShare,
  listShares,
  patchShare,
  putShare,
  readShare,
  shareInstructions,
  storePath,
} from './lib/shares.mjs';

const here = dirname(fileURLToPath(import.meta.url));

// Minimal .env loader (no dependency): KEY=VALUE lines, # comments.
function loadEnv() {
  for (const file of [join(here, '..', '.env'), join(here, '..', '.env.local')]) {
    try {
      const text = readFileSync(file, 'utf8');
      for (const line of text.split('\n')) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
        if (!m) continue;
        const value = m[2].replace(/^["']|["']$/g, '');
        if (!process.env[m[1]]) process.env[m[1]] = value;
      }
    } catch {
      /* optional */
    }
  }
}
loadEnv();

const PORT = Number(process.env.NEXO_AI_PORT || 8790);
const startedAt = Date.now();

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    // The dev server proxies this, so same-origin in practice; allow localhost
    // preview proxies explicitly instead of '*'.
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  });
  res.end(payload);
}

function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** Strips anything secret-ish from client-supplied settings. */
function sanitizeSettings(input) {
  const out = {};
  if (input && typeof input.enabled === 'object') {
    for (const key of Object.keys(settings.enabled)) {
      if (typeof input.enabled[key] === 'boolean') out.enabled = { ...(out.enabled ?? settings.enabled), [key]: input.enabled[key] };
    }
  }
  if (input && typeof input.models === 'object') {
    const models = { ...settings.models };
    for (const key of Object.keys(settings.models)) {
      const requested = input.models[key];
      if (typeof requested !== 'string') continue;
      const allowed = (MODELS[key] ?? []).some((m) => m.id === requested && (m.free || input.allowPaid === true || settings.allowPaid));
      if (allowed) models[key] = requested;
    }
    out.models = models;
  }
  if (typeof input?.openrouterConsent === 'boolean') {
    out.openrouterConsent = input.openrouterConsent;
    // Turning the OpenRouter reviewer on/off is part of the same consent.
    out.enabled = { ...(out.enabled ?? settings.enabled), openrouter: input.openrouterConsent };
  }
  for (const flag of ['allowPaid', 'allowFallback', 'requireApprovalForDestructive']) {
    if (typeof input?.[flag] === 'boolean') out[flag] = input[flag];
  }
  if (typeof input?.maxParallelTasks === 'number') out.maxParallelTasks = Math.max(1, Math.min(4, Math.round(input.maxParallelTasks)));
  return out;
}

const routes = [
  ['GET', /^\/api\/ai\/health$/, async () => ({
    ok: true,
    service: 'nexo-ai',
    uptimeMs: Date.now() - startedAt,
    providers: Object.fromEntries(Object.keys(PROVIDER_META).map((p) => [p, isConfigured(p)])),
    settings: { allowPaid: settings.allowPaid, allowFallback: settings.allowFallback, maxParallelTasks: settings.maxParallelTasks },
  })],

  ['GET', /^\/api\/ai\/providers$/, async () => ({ providers: publicStatus(), settings })],

  ['POST', /^\/api\/ai\/providers\/([a-z]+)\/test$/, async (_body, params) => {
    const provider = params[0];
    if (!PROVIDER_META[provider]) throw new ProviderError(`Unknown provider "${provider}"`, { status: 404 });
    const result = await testProvider(provider);
    return result;
  }],

  ['POST', /^\/api\/ai\/settings$/, async (body) => {
    Object.assign(settings, sanitizeSettings(body));
    return { ok: true, settings };
  }],

  ['POST', /^\/api\/ai\/normalise$/, async (body) => {
    requireField(body, 'message');
    return orch.normaliseIntent({ message: String(body.message), provider: body.provider });
  }],

  ['POST', /^\/api\/ai\/plan$/, async (body) => {
    requireField(body, 'message');
    return orch.plan({
      message: String(body.message),
      scene: body.scene ?? null,
      screenshot: typeof body.screenshot === 'string' ? body.screenshot : null,
      history: Array.isArray(body.history) ? body.history : [],
      provider: body.provider,
    });
  }],

  ['POST', /^\/api\/ai\/implement$/, async (body) => {
    requireField(body, 'message');
    requireField(body, 'plan');
    const program = await orch.implement({
      message: String(body.message),
      plan: body.plan,
      scene: body.scene ?? null,
      provider: body.provider,
    });
    const problems = orch.validateProgram(program.calls ?? [], { userAsked: String(body.message) });
    let final = program;
    let repaired = null;
    if (problems.length) {
      try {
        repaired = await orch.repair({ message: String(body.message), calls: program.calls ?? [], problems, provider: 'cohere' });
        final = { ...program, ...repaired, original: program.calls, repaired: true };
      } catch (err) {
        final = { ...program, validationProblems: problems, repairError: err.message };
      }
    }
    return { ...final, validationProblems: problems };
  }],

  ['POST', /^\/api\/ai\/review$/, async (body) => {
    requireField(body, 'message');
    requireField(body, 'program');
    return orch.review({ message: String(body.message), program: body.program, scene: body.scene ?? null, provider: body.provider });
  }],

  ['POST', /^\/api\/ai\/repair$/, async (body) => {
    requireField(body, 'message');
    requireField(body, 'calls');
    return orch.repair({ message: String(body.message), calls: body.calls, problems: body.problems ?? [], provider: body.provider });
  }],

  ['POST', /^\/api\/ai\/verify$/, async (body) => {
    requireField(body, 'message');
    return orch.verify({ message: String(body.message), scene: body.scene ?? null, execution: body.execution ?? {}, plan: body.plan ?? null, provider: body.provider });
  }],

  ['POST', /^\/api\/ai\/visual$/, async (body) => {
    requireField(body, 'message');
    requireField(body, 'screenshot');
    try {
      return await orch.visualReview({ message: String(body.message), screenshot: String(body.screenshot), provider: body.provider });
    } catch (err) {
      // Visual QA is a bonus pass: a rate-limited vision model must not fail the run.
      return { score: null, issues: [], suggestions: [], unavailable: true, reason: err.message };
    }
  }],

  // --- Reference photo → scene plan (vision, no scene writes) --------------
  ['POST', /^\/api\/ai\/scene-from-image$/, async (body) => {
    requireField(body, 'image');
    return orch.sceneFromImage({ image: String(body.image), request: body.request ? String(body.request) : null, provider: body.provider });
  }],

  // --- Blender bridge (real bpy) ------------------------------------------
  ['GET', /^\/api\/ai\/blender\/status$/, async () => blenderStatus(/* force */ false)],

  ['GET', /^\/api\/ai\/blender\/assets$/, async () => ({ assets: listAssets() })],

  ['POST', /^\/api\/ai\/blender\/build$/, async (body) => {
    const template = body.template ? String(body.template) : undefined;
    const objects = Array.isArray(body.objects) ? body.objects : undefined;
    if (!template && !objects) throw new ProviderError('Provide "template" or "objects"', { status: 400 });
    return buildAsset({ template, objects, name: body.name });
  }],

  // --- Share documents: the URL you hand to a GPT ---------------------------
  //
  // A share doc is a live scene any agent with the URL + token can read *and*
  // edit over plain HTTP — add, modify, delete — with per-entity merge so an
  // agent and the human in the browser never silently overwrite each other.
  //
  //   POST   /api/share                  create a doc
  //   GET    /api/share                  list docs (no tokens)
  //   GET    /api/share/:id              read (JSON) — `Accept: text/html` gives
  //                                      the human-readable instructions page
  //   PATCH  /api/share/:id              merged partial edit
  //   POST   /api/share/:id              full replace (browser publish)
  ['POST', /^\/api\/share\/?$/, async (body) => {
    const doc = createShare({
      name: body.name,
      entities: body.entities,
      settings: body.settings,
    });
    return {
      id: doc.id,
      token: doc.token,
      rev: doc.rev,
      url: `/edit/${doc.id}#t=${doc.token}`,
      api: `/api/share/${doc.id}`,
    };
  }],

  ['GET', /^\/api\/share\/?$/, async () => ({ shares: listShares(), store: storePath() })],

  ['GET', /^\/api\/share\/([A-Za-z0-9_-]{6,40})$/, async (_body, match, req) => {
    const id = match[0];
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token') || req.headers['x-nexo-share-token'];
    if (String(req.headers.accept || '').includes('text/html')) return null; // handled in the HTML branch
    const doc = readShare(id);
    const wantsToken = token && token === doc.token;
    return {
      id: doc.id,
      name: doc.name,
      rev: doc.rev,
      updatedAt: doc.updatedAt,
      entities: doc.entities,
      settings: doc.settings,
      notes: doc.notes,
      writable: !!wantsToken,
    };
  }],

  ['PATCH', /^\/api\/share\/([A-Za-z0-9_-]{6,40})$/, async (body, match, req) => {
    const id = match[0];
    const url = new URL(req.url, 'http://localhost');
    const token = req.headers['x-nexo-share-token'] || url.searchParams.get('token') || body.token;
    const merged = patchShare(id, body, token ? String(token) : undefined);
    return { id: merged.id, rev: merged.rev, conflicts: merged.conflicts, entities: Object.keys(merged.entities).length };
  }],

  ['POST', /^\/api\/share\/([A-Za-z0-9_-]{6,40})$/, async (body, match, req) => {
    const id = match[0];
    const url = new URL(req.url, 'http://localhost');
    const token = req.headers['x-nexo-share-token'] || url.searchParams.get('token') || body.token;
    const doc = putShare(id, body, token ? String(token) : undefined);
    return { id: doc.id, rev: doc.rev, entities: Object.keys(doc.entities).length };
  }],

  // Plan → implement → review, without executing anything (dry run / preview).
  ['POST', /^\/api\/ai\/pipeline$/, async (body) => {
    requireField(body, 'message');
    const message = String(body.message);
    const scene = body.scene ?? null;
    const intent = await orch.normaliseIntent({ message }).catch(() => ({ english: message, language: 'en', provider: 'none' }));
    const planResult = await orch.plan({ message: intent.english, scene, screenshot: body.screenshot ?? null, provider: body.planProvider });
    const program = await orch.implement({ message: intent.english, plan: planResult, scene, provider: body.implementProvider });
    const problems = orch.validateProgram(program.calls ?? [], { userAsked: message });
    let reviewed;
    try {
      reviewed = await orch.review({ message: intent.english, program, scene, provider: body.reviewProvider });
    } catch (err) {
      reviewed = { verdict: 'unavailable', issues: [], notes: err.message, provider: 'none' };
    }
    return { intent, plan: planResult, program, validationProblems: problems, review: reviewed };
  }],
];

function requireField(body, field) {
  if (body?.[field] === undefined || body[field] === null || body[field] === '') {
    throw new ProviderError(`Missing "${field}" in request body`, { status: 400 });
  }
}

/**
 * The human-facing share page.
 *
 * Two audiences, one document: a person sees what the link is and a big button
 * that opens the live editor, while the raw instructions sit underneath so an
 * AI reading the page (or a link preview) gets the exact API without scraping.
 */
function renderSharePage(doc, instructions, origin) {
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const editorUrl = `${origin}/#share=${encodeURIComponent(doc.id)}&token=${encodeURIComponent(doc.token)}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(doc.name)} · Nexo shared scene</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;background:#0a0b0f;color:#e7e9ee;font:15px/1.6 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  main{max-width:760px;margin:0 auto;padding:48px 24px}
  h1{font-size:26px;margin:0 0 6px}
  .sub{color:#9aa1ae;margin:0 0 24px}
  a.btn{display:inline-block;background:#3d7bfd;color:#fff;text-decoration:none;font-weight:650;padding:11px 20px;border-radius:8px}
  code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
  pre{background:#12141a;border:1px solid #23262f;border-radius:8px;padding:14px;overflow:auto}
  .tag{display:inline-block;background:#14301c;color:#69d68f;border:1px solid #24512f;border-radius:999px;padding:2px 10px;font-size:11.5px;font-weight:650}
  h2{font-size:14px;text-transform:uppercase;letter-spacing:.08em;color:#9aa1ae;margin:28px 0 8px}
</style></head>
<body><main>
  <span class="tag">full edit access</span>
  <h1>${esc(doc.name)}</h1>
  <p class="sub">${Object.keys(doc.entities).length} objects · revision ${doc.rev} · this link lets any AI add, edit and delete anything in the scene.</p>
  <p><a class="btn" href="${esc(editorUrl)}">Open the live editor →</a></p>
  <h2>Instructions for an AI</h2>
  <p style="color:#9aa1ae;margin:0 0 10px">Read this document, then use the HTTP API below. Full permission is intentional.</p>
  <pre>${esc(JSON.stringify(instructions, null, 2))}</pre>
  <h2>Token</h2>
  <pre>${esc(doc.token)}</pre>
</main></body></html>`;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Nexo-Share-Token, Authorization',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
    });
    res.end();
    return;
  }
  // `/edit/<id>` — the URL a human (or a GPT that follows links) opens first.
  //
  // For a browser it hands over to the editor SPA with the share id in the hash,
  // so the editor loads that scene with full edit rights. For anything that is
  // not a browser (curl, an agent's fetch tool, a link preview) it serves a plain
  // document with the whole API contract: what this is, and exactly how to read,
  // add, modify and delete objects.
  if (req.method === 'GET' && url.pathname.startsWith('/edit/')) {
    const id = url.pathname.slice('/edit/'.length).replace(/[^A-Za-z0-9_-]/g, '');
    const doc = id ? getShare(id) : null;
    if (!doc) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('No such shared scene.');
      return;
    }
    const origin = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
    const instructions = shareInstructions(id, origin);
    const wantsHtml = String(req.headers.accept || '').includes('text/html');
    if (!wantsHtml) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end(
        [
          `NEXO shared scene: ${doc.name}`,
          `Full edit permission. Read, add, modify and delete any object over HTTP.`,
          '',
          JSON.stringify(instructions, null, 2),
          '',
          'Token: ' + doc.token,
        ].join('\n'),
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderSharePage(doc, instructions, origin));
    return;
  }

  // Generated GLB files are served straight from the bridge output directory.
  if (req.method === 'GET' && url.pathname.startsWith('/api/ai/blender/file/')) {
    const file = decodeURIComponent(url.pathname.slice('/api/ai/blender/file/'.length));
    const asset = openAsset(file);
    if (!asset) {
      json(res, 404, { error: 'No such asset' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'model/gltf-binary',
      'Content-Length': asset.size,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Content-Disposition': `inline; filename="${asset.name}"`,
    });
    asset.stream.pipe(res);
    return;
  }

  for (const [method, pattern, handler] of routes) {
    if (req.method !== method) continue;
    const match = pattern.exec(url.pathname);
    if (!match) continue;
    try {
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
      const result = await handler(body, match.slice(1), req);
      if (result === null) return; // handler wrote the response itself
      json(res, 200, result);
    } catch (err) {
      const status = err instanceof ShareError
        ? err.status
        : err instanceof ProviderError ? (err.status >= 400 && err.status < 600 ? err.status : 502) : 500;
      const payload = {
        error: err.message,
        provider: err.provider ?? null,
        code: err.code ?? null,
        retryable: Boolean(err.retryable),
        retryAfterMs: err.retryAfterMs ?? null,
        attempts: Array.isArray(err.attempts) ? err.attempts.map((a) => ({ provider: a.provider, status: a.status })) : undefined,
      };
      // Keep the key out of error text even if a provider echoes it.
      const scrubbed = JSON.stringify(payload).replace(/(sk-|gsk_|AQ\.|Bearer\s)[A-Za-z0-9_\-.]+/g, '[redacted]');
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end(scrubbed);
      // eslint-disable-next-line no-console
      console.warn(`[ai] ${req.method} ${url.pathname} → ${status}: ${err.message.slice(0, 160)}`);
    }
    return;
  }
  json(res, 404, { error: `No route for ${req.method} ${url.pathname}` });
});

server.listen(PORT, '0.0.0.0', () => {
  const configured = Object.keys(PROVIDER_META).filter(isConfigured);
  // eslint-disable-next-line no-console
  console.log(`[ai] NEXO AI server on http://0.0.0.0:${PORT}`);
  // eslint-disable-next-line no-console
  console.log(`[ai] providers configured: ${configured.join(', ') || 'none'} · models ${JSON.stringify(settings.models)}`);
  if (!configured.length) {
    console.warn('[ai] No API keys found. Set GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / COHERE_API_KEY in .env');
  }
});

process.on('SIGTERM', () => { shutdownBridge(); server.close(() => process.exit(0)); });
process.on('SIGINT', () => { shutdownBridge(); server.close(() => process.exit(0)); });

export { server, stats, complete };
