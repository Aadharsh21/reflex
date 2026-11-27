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
  const db = new sqlite.DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
  return db;
}
