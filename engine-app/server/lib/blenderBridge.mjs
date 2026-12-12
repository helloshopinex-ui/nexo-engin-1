/**
 * NEXO Local Bridge — the process that actually stands between an agent and
 * Blender.
 *
 *   Studio (browser)  ──HTTP+SSE──▶  Bridge  ──WebSocket──▶  Blender add-on
 *                                     │
 *                                     ├─ validates every command against the
 *                                     │  shared protocol table (no free-form bpy)
 *                                     ├─ enforces token → project → approval
 *                                     ├─ keeps the audit log
 *                                     └─ refuses to report success without a
 *                                        matching result from Blender
 *
 * The WebSocket is the only channel into Blender, it is bound to loopback, and it
 * only speaks JSON envelopes. An agent cannot call it directly: it must come
 * through the authenticated REST surface, which is why "no arbitrary public
 * remote code execution" is enforced rather than promised.
 */
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { WebSocketServer } from 'ws';
import { BridgeAuth, TOKEN_TTL_MS } from './bridgeAuth.mjs';
import { AuditLog } from './auditLog.mjs';
import { BLENDER_COMMANDS, blenderCommand, isSafeFileName, validateBlenderArgs } from '../../src/shared/blenderProtocol.mjs';

const VERSION = '1.0.0';
const PROTOCOL = 1;

/** Commands the Studio/agent may NOT run through the plain call surface. */
const NEVER_REMOTE = new Set(['system.join']);

/**
 * Manifest of what the add-on can be asked to do, sent on every handshake. The
 * add-on reports its own capabilities (Blender version, Draco availability,
 * engines) so the bridge can refuse impossible requests *before* dispatching them.
 */
const DESCRIBE = {
  addon: 'nexo-blender',
  protocol: PROTOCOL,
  commands: BLENDER_COMMANDS.map((c) => ({ name: c.name, destructive: Boolean(c.destructive), writesFile: Boolean(c.writesFile) })),
};

export class BlenderBridge {
  constructor({ port = 8787, host = '127.0.0.1', dataDir = process.env.NEXO_BRIDGE_DATA || '/tmp/nexo-bridge', log = console.log } = {}) {
    this.port = port;
    this.host = host;
    this.dataDir = dataDir;
    this.log = log;
    // Everything the add-on may touch lives under dataDir, in one folder per kind.
    this.dirs = {
      exports: join(dataDir, 'exports'),
      renders: join(dataDir, 'renders'),
      imports: join(dataDir, 'imports'),
      projects: join(dataDir, 'projects'),
    };
    for (const dir of Object.values(this.dirs)) mkdirSync(dir, { recursive: true });

    this.audit = new AuditLog(dataDir);
    this.auth = new BridgeAuth({ audit: this.audit });
    this.blender = null; // { ws, info, connectedAt, lastSeen }
    this.progress = new Map(); // commandId → { command, step, total, note, at }
    this.subscribers = new Set(); // SSE response objects
    this.inflight = new Map(); // commandId → pending promise
    this.queue = Promise.resolve(); // Blender runs one command at a time
    this.stats = { dispatched: 0, succeeded: 0, failed: 0, denied: 0 };
    this.startedAt = Date.now();
  }

  // =========================================================================
  // lifecycle
  // =========================================================================

  async start() {
    this.server = createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({ server: this.server, path: '/blender' });
    this.wss.on('connection', (ws, req) => this.onBlenderSocket(ws, req));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, resolve);
    });
    this.sweeper = setInterval(() => {
      this.auth.sweep();
      if (!this.blender) return;
      // Heartbeat, corrected after a real failure.
      //
      // The first version of this declared Blender dead when no message had
      // arrived for 20 s. A legitimate EEVEE render takes 25–30 s on a software
      // GPU and *cannot* send anything during it (bpy is main-thread-only, so the
      // add-on is blocked inside `bpy.ops.render.render`). The bridge therefore
      // killed a healthy connection and returned
      // "Blender disconnected before confirming render.preview" for a render that
      // then succeeded on disk — the exact "reported failure for real work" that
      // this integration promises never to do.
      //
      // So: a *crash* is caught immediately by the socket close event, and a
      // command that is in flight is bounded by its own timeout. The heartbeat is
      // only for a connection that is idle and wedged. It also pings, so a live
      // but quiet Blender refreshes `lastSeen` instead of being presumed dead.
      const inFlight = this.inflight.size > 0;
      const idleFor = Date.now() - this.blender.lastSeen;
      if (!inFlight) {
        if (idleFor > 30000) {
          this.markBlenderGone('heartbeat timeout (idle)');
          return;
        }
        if (idleFor > 10000) this.send(this.blender.ws, { type: 'ping', at: Date.now() });
      }
    }, 5000);
    this.sweeper.unref?.();
    this.audit.record('bridge-started', { port: this.port, version: VERSION, dataDir: this.dataDir });
    return { port: this.port, host: this.host };
  }

  async stop() {
    clearInterval(this.sweeper);
    for (const [, pending] of this.inflight) pending.reject(new Error('Bridge stopping'));
    this.inflight.clear();
    try {
      this.blender?.ws.close();
    } catch {
      /* already gone */
    }
    await new Promise((resolve) => this.server.close(resolve));
    this.wss.close();
  }

  // =========================================================================
  // Blender side (WebSocket)
  // =========================================================================

  onBlenderSocket(ws, req) {
    const remote = req.socket.remoteAddress || '?';
    const isLoopback = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(remote);
    if (!isLoopback) {
      this.audit.record('blender-rejected', { reason: 'non-loopback', remote });
      ws.close(1008, 'loopback only');
      return;
    }
    if (this.blender) {
      // One Blender per bridge: a second connection would make "where did that
      // asset go" unanswerable. The old socket is told why.
      this.audit.record('blender-replaced', { previous: this.blender.info?.blenderVersion ?? null });
      try {
        this.blender.ws.send(JSON.stringify({ type: 'superseded' }));
        this.blender.ws.close(1000, 'replaced');
      } catch {
        /* ignore */
      }
    }

    this.blender = { ws, info: null, connectedAt: Date.now(), lastSeen: Date.now() };
    this.audit.record('blender-connected', { remote });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        this.audit.record('blender-bad-frame', {});
        return;
      }
      this.onBlenderMessage(msg);
    });

    ws.on('close', () => {
      if (this.blender?.ws === ws) this.markBlenderGone('socket closed');
    });
    ws.on('error', () => {
      if (this.blender?.ws === ws) this.markBlenderGone('socket error');
    });

    // Tell the add-on exactly what this bridge expects.
    this.send(ws, { type: 'hello', protocol: PROTOCOL, bridgeVersion: VERSION, describe: DESCRIBE, pairingAvailable: true });
  }

  markBlenderGone(reason) {
    if (!this.blender) return;
    this.audit.record('blender-disconnected', { reason });
    this.blender = null;
    for (const [id, pending] of this.inflight) {
      pending.reject(new Error(`Blender disconnected before confirming "${pending.command}".`));
      this.inflight.delete(id);
    }
    this.broadcast({ type: 'blender-status', connected: false, reason });
  }

  send(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  onBlenderMessage(msg) {
    if (!this.blender) return;
    this.blender.lastSeen = Date.now();

    switch (msg.type) {
      case 'join': {
        // The add-on identifies itself and proves it knows the pairing code path.
        this.blender.info = {
          blenderVersion: msg.blenderVersion || 'unknown',
          addonVersion: msg.addonVersion || 'unknown',
          pythonVersion: msg.pythonVersion || null,
          capabilities: msg.capabilities || {},
          platform: msg.platform || null,
        };
        this.audit.record('blender-joined', {
          blenderVersion: this.blender.info.blenderVersion,
          addonVersion: this.blender.info.addonVersion,
          capabilities: this.blender.info.capabilities,
        });
        this.send(this.blender.ws, { type: 'welcome', protocol: PROTOCOL, pairing: this.pairingSnapshot() });
        this.broadcast({ type: 'blender-status', connected: true, info: this.blender.info });
        break;
      }
      case 'result': {
        const pending = this.inflight.get(msg.id);
        this.progress.delete(msg.id);
        if (!pending) {
          this.audit.record('result-unmatched', { id: msg.id });
          break;
        }
        this.inflight.delete(msg.id);
        if (msg.ok) {
          this.stats.succeeded += 1;
          this.audit.record('command-succeeded', { command: pending.command, id: msg.id, ms: Date.now() - pending.startedAt });
          pending.resolve({ ok: true, result: msg.result ?? null, durationMs: Date.now() - pending.startedAt });
        } else {
          this.stats.failed += 1;
          this.audit.record('command-failed', { command: pending.command, id: msg.id, error: msg.error, where: msg.where });
          pending.resolve({ ok: false, error: msg.error || 'Blender reported a failure.', where: msg.where ?? null, traceback: msg.traceback ?? null });
        }
        break;
      }
      case 'progress': {
        const entry = { command: msg.command, step: msg.step ?? null, total: msg.total ?? null, note: msg.note ?? null, at: Date.now() };
        this.progress.set(msg.id, entry);
        this.broadcast({ type: 'progress', id: msg.id, ...entry });
        break;
      }
      case 'pong':
        break;
      case 'history': {
        this.broadcast({ type: 'addon-history', entries: Array.isArray(msg.entries) ? msg.entries.slice(0, 100) : [] });
        break;
      }
      default:
        this.audit.record('blender-unknown-frame', { type: msg.type });
    }
  }

  /**
   * Dispatches one command and resolves only when Blender answers.
   *
   * This is where "never claim a task succeeded unless Blender confirms it" is
   * implemented: there is no optimistic path, no timeout-and-assume. If Blender
   * goes away, the promise rejects; if it answers `ok:false`, the caller gets the
   * error text and the traceback.
   */
  dispatch(command, args, { timeoutMs = 900000 } = {}) {
    // 15 minutes, because this has to cover the *worst* real render, not the
    // average one: a 1920×1080 EEVEE frame on a CPU-only 8 GB box (the stated
    // target hardware) spends minutes in `bpy.ops.render.render`, and rendering is
    // main-thread — Blender cannot say "still working". A too-short deadline here
    // makes the bridge declare failure for a render that then succeeds on disk,
    // which is exactly the dishonest outcome this project forbids. Callers that
    // know better pass their own timeout.

    if (!this.blender) {
      return Promise.resolve({ ok: false, error: 'Blender is not connected. Open Blender and connect the NEXO add-on.' });
    }
    const id = `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const ws = this.blender.ws;

    // Serialise: two geometry builds mutating the same scene concurrently is how
    // you get corrupt meshes. Blender is single-threaded here anyway.
    const run = async () => {
      const startedAt = Date.now();
      this.stats.dispatched += 1;
      return new Promise((resolve) => {
        let timer = null;
        const finish = (value) => {
          if (timer) clearTimeout(timer);
          this.inflight.delete(id);
          resolve(value);
        };
        this.inflight.set(id, { resolve: finish, reject: (e) => finish({ ok: false, error: String(e?.message || e) }), command, startedAt });
        timer = setTimeout(() => {
          if (!this.inflight.has(id)) return;
          this.progress.delete(id);
          this.audit.record('command-timeout', { command, id, timeoutMs });
          finish({ ok: false, error: `Blender did not answer "${command}" within ${Math.round(timeoutMs / 1000)}s.`, timeout: true });
        }, timeoutMs);
        timer.unref?.();
        if (!this.send(ws, { type: 'command', id, command, args })) {
          finish({ ok: false, error: 'Could not reach Blender: the socket is closed.' });
        }
      });
    };

    const chained = this.queue.then(run, run);
    this.queue = chained.then(
      () => undefined,
      () => undefined,
    );
    return chained;
  }

  // =========================================================================
  // Studio side (REST + SSE)
  // =========================================================================

  pairingSnapshot() {
    const now = Date.now();
    return { available: true, codeTtlMs: TOKEN_TTL_MS, now };
  }

  broadcast(payload) {
    const frame = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.subscribers) {
      try {
        res.write(frame);
      } catch {
        this.subscribers.delete(res);
      }
    }
  }

  status() {
    const info = this.blender?.info ?? null;
    return {
      bridge: { version: VERSION, protocol: PROTOCOL, uptimeMs: Date.now() - this.startedAt, port: this.port },
      blender: this.blender
        ? {
            connected: true,
            since: this.blender.connectedAt,
            lastSeenMsAgo: Date.now() - this.blender.lastSeen,
            version: info?.blenderVersion ?? null,
            addonVersion: info?.addonVersion ?? null,
            pythonVersion: info?.pythonVersion ?? null,
            capabilities: info?.capabilities ?? {},
            platform: info?.platform ?? null,
          }
        : { connected: false },
      stats: this.stats,
      sessions: this.auth.activeSessions().length,
      pendingApprovals: this.auth.pendingApprovals().length,
      dataDir: this.dataDir,
    };
  }

  json(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Nexo-Bridge-Token',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    });
    res.end(payload);
  }

  async readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_000_000) throw new Error('Request body too large');
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  bearer(req, url) {
    const header = String(req.headers.authorization || '');
    if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
    return url.searchParams.get('token') || req.headers['x-nexo-bridge-token'] || null;
  }

  async handleHttp(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const path = url.pathname;

    if (req.method === 'OPTIONS') {
      this.json(res, 204, {});
      return;
    }

    try {
      // --- public: liveness and pairing -----------------------------------
      if (req.method === 'GET' && path === '/health') {
        this.json(res, 200, { ok: true, bridge: VERSION, protocol: PROTOCOL });
        return;
      }

      // --- asset files (self-authenticating) -------------------------------
      // <img> and GLTFLoader cannot send an Authorization header, so each file is
      // fetched with its own short-lived signature: HMAC over the exact path and
      // expiry, minted only for an authenticated session. This sits *before* the
      // session gate because the signature *is* the authentication here — nothing
      // else is reachable without a bearer token.
      if (req.method === 'GET' && path.startsWith('/api/bridge/asset/')) {
        const rest = decodeURIComponent(path.slice('/api/bridge/asset/'.length));
        const sig = url.searchParams.get('sig');
        const checked = sig
          ? this.verifyAssetSig(rest, sig, Number(url.searchParams.get('exp') || 0))
          : { ok: false, error: 'Asset links must be signed.' };
        if (!checked.ok) {
          this.stats.denied += 1;
          this.audit.record('request-denied', { path, reason: checked.error });
          this.json(res, 401, { error: checked.error });
          return;
        }
        this.serveAsset(req, res, rest);
        return;
      }

      if (req.method === 'GET' && path === '/api/bridge/status') {
        // Status is safe to expose on loopback: no tokens, no file contents.
        this.json(res, 200, this.status());
        return;
      }

      // The *Blender* side of pairing: the add-on asks for a code to display.
      //
      // Unauthenticated by necessity (Blender has no session yet) but bounded: the
      // server only listens on loopback, a code is rate-limited, it expires in 90 s,
      // it is single-use, and possession of it is worthless without the human
      // pasting it into an authenticated Studio. A pairing code is a *handshake*,
      // not a grant — the token that comes out of `POST /api/bridge/pair` is the
      // grant, and it is bound to one project.
      if (req.method === 'POST' && path === '/api/bridge/pairing') {
        const remote = req.socket.remoteAddress || '';
        if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(remote)) {
          this.audit.record('pairing-code-refused', { reason: 'non-loopback', remote });
          this.json(res, 403, { error: 'Pairing codes are only issued on loopback.' });
          return;
        }
        const now = Date.now();
        if (this.lastPairingIssue && now - this.lastPairingIssue < 2000) {
          this.json(res, 429, { error: 'Slow down: a code was just issued.' });
          return;
        }
        this.lastPairingIssue = now;
        const issued = this.auth.issuePairingCode();
        this.broadcast({ type: 'pairing-code-issued', expiresAt: issued.expiresAt });
        this.json(res, 200, { code: issued.code, expiresAt: issued.expiresAt, ttlMs: TOKEN_TTL_MS });
        return;
      }

      // The *Studio* side of pairing: the human has already signed in to NEXO and
      // pasted the code Blender is showing. A URL alone gets nothing here.
      if (req.method === 'POST' && path === '/api/bridge/pair') {
        const body = await this.readJson(req);
        if (!body.code) {
          this.json(res, 400, { error: 'Missing pairing code.' });
          return;
        }
        const claimed = this.auth.claimPairingCode(body.code, { projectId: body.projectId ?? null, origin: body.origin ?? null });
        if (!claimed.ok) {
          this.json(res, 401, { error: claimed.error });
          return;
        }
        this.broadcast({ type: 'paired', projectId: claimed.projectId });
        this.json(res, 200, { token: claimed.token, expiresAt: claimed.expiresAt, projectId: claimed.projectId });
        return;
      }

      // --- authenticated from here ---------------------------------------
      const token = this.bearer(req, url);
      const verified = this.auth.verifyToken(token);
      if (!verified.ok) {
        this.stats.denied += 1;
        this.audit.record('request-denied', { path, reason: verified.error });
        this.json(res, 401, { error: verified.error });
        return;
      }
      const session = verified.session;

      if (req.method === 'GET' && path === '/api/bridge/events') {
        this.serveEvents(req, res);
        return;
      }

      if (req.method === 'GET' && path === '/api/bridge/commands') {
        this.json(res, 200, { protocol: PROTOCOL, commands: BLENDER_COMMANDS });
        return;
      }

      if (req.method === 'GET' && path === '/api/bridge/approvals') {
        this.json(res, 200, { approvals: this.auth.pendingApprovals() });
        return;
      }

      if (req.method === 'POST' && path === '/api/bridge/approvals/decide') {
        const body = await this.readJson(req);
        const decision = this.auth.decideApproval(body.id, Boolean(body.approve), { decidedBy: body.decidedBy || 'studio' });
        this.json(res, decision.ok ? 200 : 400, decision);
        return;
      }

      if (req.method === 'GET' && path === '/api/bridge/history') {
        this.json(res, 200, { entries: this.audit.recent(Number(url.searchParams.get('limit') || 60)) });
        return;
      }

      // The one endpoint an agent uses: run a named, validated command.
      if (req.method === 'POST' && path === '/api/bridge/call') {
        const body = await this.readJson(req);
        this.stats.dispatched += 0; // counted in dispatch()
        const outcome = await this.callCommand(body, session, { token: Boolean(token) });
        this.json(res, outcome.status, outcome.body);
        return;
      }

      if (req.method === 'POST' && path === '/api/bridge/render/preview') {
        const body = await this.readJson(req);
        const outcome = await this.callCommand({ command: 'render.preview', args: body.args ?? body }, session, { token: true });
        this.json(res, outcome.status, outcome.body);
        return;
      }

      // --- asset store ----------------------------------------------------
      if (req.method === 'GET' && path === '/api/bridge/assets') {
        this.json(res, 200, { assets: this.listAssets(Number(url.searchParams.get('limit') || 40), url.searchParams.get('kind')) });
        return;
      }


      this.json(res, 404, { error: `No such bridge endpoint: ${path}` });
    } catch (err) {
      this.audit.record('bridge-error', { path, error: String(err?.message || err) });
      this.json(res, 500, { error: String(err?.message || err) });
    }
  }

  serveEvents(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(`data: ${JSON.stringify({ type: 'hello', status: this.status() })}\n\n`);
    this.subscribers.add(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': keep-alive\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 15000);
    keepAlive.unref?.();
    req.on('close', () => {
      clearInterval(keepAlive);
      this.subscribers.delete(res);
    });
  }

  /**
   * Validates, authorises, dispatches, and reports honestly.
   *
   * Order matters and is the security design:
   *   1. command must exist in the shared table (no free-form bpy)
   *   2. arguments must pass the table's types/bounds/enums (unknown keys dropped)
   *   3. file-name arguments must stay inside the workspace
   *   4. destructive commands need an approval bound to command+args
   *   5. only then is anything sent to Blender
   *   6. the response reports exactly what Blender said, never more
   */
  async callCommand(input, session, meta = {}) {
    const command = String(input.command || '');
    const spec = blenderCommand(command);
    if (!spec || NEVER_REMOTE.has(command)) {
      this.stats.denied += 1;
      this.audit.record('call-denied', { command, reason: 'unknown-command' });
      return { status: 400, body: { ok: false, error: `Unknown command "${command}".`, code: 'E_UNKNOWN_COMMAND' } };
    }

    const validated = validateBlenderArgs(command, input.args ?? {});
    if (!validated.ok) {
      this.stats.denied += 1;
      this.audit.record('call-denied', { command, reason: 'invalid-args', problems: validated.problems });
      return { status: 400, body: { ok: false, error: validated.problems.join(' '), code: 'E_INVALID_ARGS', problems: validated.problems } };
    }
    const args = validated.args;

    // File arguments are confined to the bridge workspace.
    for (const key of ['fileName']) {
      if (args[key] !== undefined && !isSafeFileName(String(args[key]), [])) {
        this.audit.record('call-denied', { command, reason: 'unsafe-file-name', value: String(args[key]) });
        return { status: 400, body: { ok: false, error: 'That file name is not allowed (no folders, no "..").', code: 'E_UNSAFE_PATH' } };
      }
    }

    if (spec.destructive) {
      const consumed = this.auth.consumeApproval(input.approvalId, command, args);
      if (!consumed.ok) {
        const request = this.auth.requestApproval({ command, args, session, reason: input.reason });
        this.broadcast({ type: 'approval-requested', ...request });
        this.audit.record('approved-action-blocked', { command, because: consumed.error });
        return {
          status: 428, // Precondition Required — deliberately not a plain 403
          body: {
            ok: false,
            code: 'E_APPROVAL_REQUIRED',
            error: `${spec.summary} is destructive. Approve it first.`,
            approvalId: request.id,
            expiresAt: request.expiresAt,
            command,
            args,
          },
        };
      }
      this.audit.record('approved-action-run', { command, decidedBy: consumed.decidedBy });
    }

    if (!this.blender) {
      return { status: 503, body: { ok: false, error: 'Blender is not connected.', code: 'E_NO_BLENDER' } };
    }

    // Refuse requests the connected Blender cannot physically satisfy.
    const caps = this.blender.info?.capabilities ?? {};
    if (command === 'asset.export' && args.draco && caps.draco === false) {
      return {
        status: 409,
        body: {
          ok: false,
          code: 'E_UNSUPPORTED',
          error: 'This Blender build has no Draco library, so Draco compression is unavailable. Retry with draco:false.',
        },
      };
    }

    const outcome = await this.dispatch(command, args);
    if (!outcome.ok) {
      return { status: 502, body: { ...outcome, code: 'E_BLENDER_FAILED', command } };
    }

    // Everything a caller needs to *use* the result — resolved against the real
    // file Blender wrote, not a guess.
    const result = outcome.result ?? {};
    const body = { ok: true, command, result, durationMs: outcome.durationMs };
    if (typeof result.fileName === 'string') {
      // Which folder does this command's file live in? `asset.import` reads from
      // imports/, exports write to exports/, renders to renders/, .blend files to
      // projects/. Getting this wrong once made a successful import look like a
      // missing file, so it is spelled out rather than inferred from a prefix.
      const kind =
        command === 'render.preview'
          ? 'renders'
          : command === 'asset.import'
            ? 'imports'
            : command.startsWith('project.')
              ? 'projects'
              : 'exports';
      const info = this.fileInfo(kind, result.fileName);
      if (info) body.asset = { ...info, url: this.signedAssetUrl(kind, result.fileName) };
      else if (command.startsWith('asset.export') || command === 'render.preview') {
        // Blender said it wrote a file, but the file is not there. Do not pretend.
        return {
          status: 502,
          body: { ok: false, code: 'E_FILE_MISSING', command, error: `Blender reported ${result.fileName}, but that file is not in ${kind}/.`, result },
        };
      }
    }
    return { status: 200, body };
  }

  // =========================================================================
  // files
  // =========================================================================

  /** Resolves a name inside one managed folder, refusing anything that escapes. */
  resolveIn(kind, name) {
    const dir = this.dirs[kind];
    if (!dir || !isSafeFileName(name, [])) return null;
    const full = normalize(join(dir, name));
    if (!full.startsWith(dir + sep)) return null;
    return full;
  }

  fileInfo(kind, name) {
    const full = this.resolveIn(kind, name);
    if (!full || !existsSync(full)) return null;
    const st = statSync(full);
    return { kind, fileName: name, size: st.size, modifiedAt: st.mtimeMs };
  }

  /** Public (signed) URL for one asset, for <img>/GLTFLoader consumption. */
  signedAssetUrl(kind, name) {
    return this.signAsset(`${kind}/${encodeURIComponent(name)}`).url;
  }

  listAssets(limit = 40, kind = null) {
    const kinds = kind ? [kind] : ['exports', 'renders'];
    const out = [];
    for (const k of kinds) {
      const dir = this.dirs[k];
      if (!dir || !existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        if (!/\.(glb|gltf|png|jpg|jpeg|blend|obj|fbx|stl)$/i.test(name)) continue;
        const info = this.fileInfo(k, name);
        if (info) out.push({ ...info, url: this.signedAssetUrl(k, name) });
      }
    }
    return out.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, Math.max(1, Math.min(limit, 200)));
  }

  /**
   * Signs one asset path for 15 minutes. The signature covers the path *and* the
   * expiry, so it cannot be widened to another file or replayed later.
   */
  signAsset(rest, ttlMs = 15 * 60 * 1000) {
    const exp = Date.now() + ttlMs;
    const sig = createHmac('sha256', this.auth.secret).update(`${rest}|${exp}`).digest('base64url');
    return { sig, exp, url: `/api/bridge/asset/${rest}?sig=${sig}&exp=${exp}` };
  }

  verifyAssetSig(rest, sig, exp) {
    if (!exp || exp < Date.now()) return { ok: false, error: 'Asset link expired. Reload the panel.' };
    const expected = createHmac('sha256', this.auth.secret).update(`${rest}|${exp}`).digest('base64url');
    const a = Buffer.from(expected);
    const b = Buffer.from(String(sig));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: 'Bad asset signature.' };
    return { ok: true };
  }

  serveAsset(req, res, rest) {
    const [kind, ...tail] = rest.split('/');
    const name = tail.join('/');
    if (!['exports', 'renders', 'imports', 'projects'].includes(kind)) {
      this.json(res, 404, { error: 'Unknown asset kind.' });
      return;
    }
    const full = this.resolveIn(kind, name);
    if (!full || !existsSync(full)) {
      this.json(res, 404, { error: 'No such asset.' });
      return;
    }
    const st = statSync(full);
    const type = name.toLowerCase().endsWith('.glb')
      ? 'model/gltf-binary'
      : name.toLowerCase().endsWith('.gltf')
        ? 'model/gltf+json'
        : /\.png$/i.test(name)
          ? 'image/png'
          : /\.jpe?g$/i.test(name)
            ? 'image/jpeg'
            : 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Content-Disposition': `inline; filename="${name}"`,
    });
    // Streamed, never buffered: a 200 MB GLB must not land in the bridge's RAM.
    createReadStream(full).pipe(res);
  }
}
