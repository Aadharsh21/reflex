import type { DatabaseSync } from 'node:sqlite';

let filtered = false;

/**
 * Load `node:sqlite` lazily, without its ExperimentalWarning on Node versions that still print
 * one. Loading lazily also keeps SQLite out of code paths that never touch the database.
 */
export function openDatabase(path: string): DatabaseSync {
  if (!filtered) {
    filtered = true;
    const emit = process.emitWarning.bind(process);
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
      const text = typeof warning === 'string' ? warning : warning.message;
      if (/SQLite is an experimental feature/i.test(text)) return;
      // biome-ignore lint/suspicious/noExplicitAny: forwarding Node's overloaded signature as-is
      (emit as any)(warning, ...rest);
    }) as typeof process.emitWarning;
  }
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  // Wait for other rfx processes (the background refresh, a second terminal) instead of
  // failing with "database is locked". The timeout must be set before switching to WAL.
  const db = new sqlite.DatabaseSync(path, { timeout: 10_000 });
  db.exec('PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;');
  // Switching a new file to WAL needs an exclusive lock, and SQLite can refuse it at once
  // (no busy wait) while another process is doing the same. WAL sticks to the file, so only
  // the first opener switches; the others retry briefly until they see it.
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const row = db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
      if (row?.journal_mode === 'wal') break;
      db.exec('PRAGMA journal_mode = WAL');
      break;
    } catch (err) {
      if (!/locked|busy/i.test((err as Error).message) || Date.now() > deadline) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 + Math.random() * 50);
    }
  }
  return db;
}
