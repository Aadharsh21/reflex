import { createHash, randomBytes } from 'node:crypto';

/** Hex SHA-256 of a string or buffer. */
export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** First `n` hex characters of the SHA-256 (default 8): stable short ids for placeholders. */
export function shortHash(data: string | Uint8Array, n = 8): string {
  return sha256(data).slice(0, n);
}

/** Sortable, collision-resistant id: base36 time + random suffix. */
export function newId(prefix = ''): string {
  const t = Date.now().toString(36).padStart(9, '0');
  const r = randomBytes(5).toString('hex');
  return `${prefix}${t}${r}`;
}
