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
  db.exec('PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return db;
}
