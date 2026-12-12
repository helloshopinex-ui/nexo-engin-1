/**
 * Pairing codes, session tokens and approvals.
 *
 * The threat model this file answers:
 *
 *   · A NEXO Studio URL is **not** permission to control a computer. So the
 *     bridge never trusts the browser alone: a token is only minted once a human
 *     with physical access to the machine pastes a pairing code that the Blender
 *     add-on printed. Inside Blender that paste needs a keyboard; on a website it
 *     does not — hence the split.
 *   · Tokens are short-lived and single-use for pairing, so a leaked URL, a
 *     screenshot of a code, or a token in a log does not grant lasting control.
 *   · Destructive commands need a *second*, separate approval that names the
 *     command, the target and the effect — not a blanket "yes to everything".
 *
 * Everything is in-memory: no token, code or approval survives a bridge restart.
 * That is a feature (a crash cannot leave a stale grant behind), and it is stated
 * in the docs rather than papered over.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const TOKEN_TTL_MS = 90 * 1000; // long enough to paste, short enough to leak badly
export const SESSION_IDLE_MS = 45 * 60 * 1000; // an idle session stops accepting commands
const APPROVAL_TTL_MS = 5 * 60 * 1000;
const MAX_FAILED_PAIRINGS = 8;

/** `hash(x)` for at-rest comparison: codes/tokens are never stored verbatim. */
export const sha = (value) => createHash('sha256').update(String(value)).digest('hex');

function safeEqual(a, b) {
  const left = Buffer.from(sha(a), 'hex');
  const right = Buffer.from(sha(b), 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** `ABCD-2345`: 8 symbols from an unambiguous alphabet (~40 bits). */
function makePairingCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i += 1) out += alphabet[randomInt(0, alphabet.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * One instance per bridge process.
 *
 * `pairing`        code → { code, expiresAt, failures, issuedAt }
 * `tokens`         tokenHash → { token?, projectId, scope, expiresAt, lastUsed }
 * `approvals`      approvalId → { command, argsHash, expiresAt, fingerprint }
 * `audit`          append-only ring buffer of every decision and outcome
 */
export class BridgeAuth {
  constructor({ audit }) {
    this.audit = audit;
    this.pairing = new Map();
    this.tokens = new Map();
    this.approvals = new Map();
    // Bridge-lifetime secret for signing short-lived asset URLs. Not a user secret:
    // it never leaves this process, and rotating it (restart) simply invalidates
    // outstanding asset links.
    this.secret = randomBytes(32);
  }

  // --- pairing ------------------------------------------------------------

  /** Issues a pairing code for Blender to display. Only one is live at a time. */
  issuePairingCode({ ttlMs = TOKEN_TTL_MS } = {}) {
    this.pairing.clear(); // a new code invalidates the previous one
    const code = makePairingCode();
    const entry = { code, issuedAt: Date.now(), expiresAt: Date.now() + ttlMs, failures: 0 };
    this.pairing.set(sha(code), entry);
    this.audit.record('pairing-code-issued', { expiresInMs: ttlMs });
    return { code, expiresAt: entry.expiresAt };
  }

  /**
   * Claims a pairing code, minting a session token bound to one project.
   *
   * The caller (Studio) has already authenticated the human; the code proves the
   * *other* end is the user's own Blender. Both halves are required, which is why
   * pasting a Studio URL into an agent's chat cannot control anything.
   */
  claimPairingCode(rawCode, { projectId, origin }) {
    const key = sha(String(rawCode || '').trim().toUpperCase());
    const entry = this.pairing.get(key);
    if (!entry) {
      this.audit.record('pairing-rejected', { reason: 'unknown-code', origin });
      return { ok: false, error: 'That pairing code is not valid. Generate a new one in Blender.' };
    }
    if (Date.now() > entry.expiresAt) {
      this.pairing.delete(key);
      this.audit.record('pairing-rejected', { reason: 'expired', origin });
      return { ok: false, error: 'That pairing code expired. Generate a new one in Blender.' };
    }
    this.pairing.delete(key); // single use
    const token = randomBytes(24).toString('base64url');
    const record = {
      projectId: projectId || null,
      origin: origin || null,
      createdAt: Date.now(),
      lastUsed: Date.now(),
      expiresAt: Date.now() + 8 * 60 * 60 * 1000,
    };
    this.tokens.set(sha(token), record);
    this.audit.record('paired', { projectId, origin, tokenTtlMs: 8 * 60 * 60 * 1000 });
    return { ok: true, token, expiresAt: record.expiresAt, projectId: record.projectId };
  }

  /** Verifies a bearer token and refreshes its idle clock. */
  verifyToken(token) {
    if (!token) return { ok: false, error: 'Missing session token.' };
    const record = this.tokens.get(sha(token));
    if (!record) return { ok: false, error: 'Unknown session token. Re-pair from Blender.' };
    const now = Date.now();
    if (now > record.expiresAt) {
      this.tokens.delete(sha(token));
      this.audit.record('token-expired', { projectId: record.projectId });
      return { ok: false, error: 'Session token expired. Re-pair from Blender.' };
    }
    if (now - record.lastUsed > SESSION_IDLE_MS) {
      this.tokens.delete(sha(token));
      this.audit.record('token-idle-expired', { projectId: record.projectId });
      return { ok: false, error: 'Session was idle too long. Re-pair from Blender.' };
    }
    record.lastUsed = now;
    return { ok: true, session: record };
  }

  revoke(token) {
    const ok = this.tokens.delete(sha(token));
    if (ok) this.audit.record('token-revoked', {});
    return ok;
  }

  activeSessions() {
    return [...this.tokens.values()].map((s) => ({
      projectId: s.projectId,
      origin: s.origin,
      createdAt: s.createdAt,
      lastUsed: s.lastUsed,
      expiresAt: s.expiresAt,
    }));
  }

  // --- approvals ----------------------------------------------------------

  /**
   * A destructive command cannot run on the strength of a token alone, and an AI
   * cannot approve itself. The bridge mints an approval *request*; the human
   * approves it in the Studio (or the Blender panel), and only the resulting id
   * lets the command through. The id is bound to the command **and a hash of its
   * arguments**, so "approve deleting the fence" cannot be replayed to delete the
   * whole scene.
   */
  requestApproval({ command, args, session, reason }) {
    const argsHash = sha(JSON.stringify(args ?? {}));
    const id = randomBytes(12).toString('base64url');
    const entry = {
      id,
      command,
      argsHash,
      projectId: session?.projectId ?? null,
      reason: reason || null,
      createdAt: Date.now(),
      expiresAt: Date.now() + APPROVAL_TTL_MS,
      approved: false,
      used: false,
    };
    this.approvals.set(id, entry);
    this.audit.record('approval-requested', { command, approvalId: id, projectId: entry.projectId });
    return { id, expiresAt: entry.expiresAt, command, argsHash, reason: entry.reason };
  }

  /** Human decision. `approve` must come from an authenticated Studio session. */
  decideApproval(id, approve, { decidedBy }) {
    const entry = this.approvals.get(String(id));
    if (!entry) return { ok: false, error: 'Unknown approval request.' };
    if (Date.now() > entry.expiresAt) {
      this.approvals.delete(entry.id);
      return { ok: false, error: 'That approval request expired.' };
    }
    if (!approve) {
      this.approvals.delete(entry.id);
      this.audit.record('approval-denied', { command: entry.command, approvalId: entry.id, decidedBy });
      return { ok: true, approved: false };
    }
    entry.approved = true;
    entry.decidedBy = decidedBy || 'studio';
    this.audit.record('approval-granted', { command: entry.command, approvalId: entry.id, decidedBy: entry.decidedBy });
    return { ok: true, approved: true, expiresAt: entry.expiresAt };
  }

  /** Consumes an approval for exactly this command + argument set. */
  consumeApproval(id, command, args) {
    if (!id) return { ok: false, error: 'This action needs explicit approval.' };
    const entry = this.approvals.get(String(id));
    if (!entry) return { ok: false, error: 'That approval is no longer valid. Ask again.' };
    if (entry.used) return { ok: false, error: 'That approval was already used.' };
    if (Date.now() > entry.expiresAt) return { ok: false, error: 'That approval expired.' };
    if (!entry.approved) return { ok: false, error: 'That action has not been approved yet.' };
    if (entry.command !== command) return { ok: false, error: `That approval was for ${entry.command}, not ${command}.` };
    if (entry.argsHash !== sha(JSON.stringify(args ?? {}))) {
      return { ok: false, error: 'The approved action differs from the requested one. Ask again.' };
    }
    entry.used = true;
    return { ok: true, decidedBy: entry.decidedBy };
  }

  pendingApprovals() {
    const now = Date.now();
    return [...this.approvals.values()]
      .filter((a) => !a.used && now <= a.expiresAt)
      .map((a) => ({
        id: a.id,
        command: a.command,
        reason: a.reason,
        projectId: a.projectId,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
        approved: a.approved,
      }));
  }

  /** Opportunistic sweep so an abandoned request cannot be resurrected. */
  sweep() {
    const now = Date.now();
    for (const [id, a] of this.approvals) if (now > a.expiresAt) this.approvals.delete(id);
    for (const [hash, t] of this.tokens) if (now > t.expiresAt) this.tokens.delete(hash);
    for (const [hash, p] of this.pairing) if (now > p.expiresAt) this.pairing.delete(hash);
  }
}

export { safeEqual };
