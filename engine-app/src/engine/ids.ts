/**
 * Deterministic-ish id helpers used across the engine, editor, cloud layer and
 * automation bridge.
 */
export function uid(prefix = 'id'): string {
  const rnd = Math.random().toString(36).slice(2, 10);
  const t = Date.now().toString(36).slice(-6);
  return `${prefix}_${t}${rnd}`;
}

export function shortHash(input: string): string {
  // FNV-1a 32 bit — stable, non-cryptographic, used for UI keys only.
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function clone<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* fall through to JSON clone for non-cloneable values */
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Browser-safe random token for sessions / agent grants. */
export function secureToken(bytes = 24): string {
  const buf = new Uint8Array(bytes);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < bytes; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}
