/**
 * Append-only audit log for everything the bridge does.
 *
 * Every line answers "who asked for what, was it allowed, and what did Blender
 * actually say". That is the difference between an integration and a remote code
 * execution port: after the fact, you can reconstruct exactly what happened.
 *
 * Written to `<data>/audit.log` (JSON lines) and mirrored in a bounded in-memory
 * ring so the Studio can show recent activity without reading the file.
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const RING = 300;
/** Values that must never appear in a log line, even if a caller sends them. */
const SECRET_KEYS = /^(token|code|password|secret|authorization|apikey|api_key)$/i;

function scrub(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[deep]';
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrub(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SECRET_KEYS.test(key) ? '[redacted]' : scrub(val, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 400) return `${value.slice(0, 400)}…`;
  return value;
}

export class AuditLog {
  constructor(dir) {
    this.dir = dir;
    this.file = join(dir, 'audit.log');
    this.ring = [];
    try {
      mkdirSync(dirname(this.file), { recursive: true });
    } catch {
      /* the caller reports a real error if the directory is unusable */
    }
  }

  record(event, detail = {}) {
    const entry = { at: new Date().toISOString(), event, ...scrub(detail) };
    this.ring.push(entry);
    if (this.ring.length > RING) this.ring.shift();
    try {
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`);
    } catch {
      // A full disk must not stop a pairing or a render; the ring still has it.
    }
    return entry;
  }

  recent(limit = 50) {
    return this.ring.slice(-Math.max(1, Math.min(limit, RING))).reverse();
  }

  /** Reads the tail of the on-disk log (survives restarts). */
  tailFromDisk(limit = 200) {
    try {
      if (!existsSync(this.file)) return [];
      const lines = readFileSync(this.file, 'utf8').trim().split('\n');
      return lines
        .slice(-limit)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .reverse();
    } catch {
      return [];
    }
  }
}
