import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { segment } from '@reflex/compiler/segment';
import { safeFileName } from '@reflex/core/home';
import { type Episode, EpisodeSchema } from '@reflex/core/ir';
import type { JournalLine } from '@reflex/core/journal';
import { findRepoRoot } from '@reflex/core/paths';
import { type TranscriptMessage, transcriptMessages, usageByWindow } from '@reflex/core/usage';
import { openDatabase } from './sqlite.ts';

const MIGRATIONS: string[] = [
  `CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     cwd TEXT NOT NULL,
     root TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER NOT NULL,
     prompts INTEGER NOT NULL DEFAULT 0,
     actions INTEGER NOT NULL DEFAULT 0,
     episodes INTEGER NOT NULL DEFAULT 0,
     journal_file TEXT NOT NULL,
     journal_bytes INTEGER NOT NULL DEFAULT 0,
     ingested_at INTEGER NOT NULL
   );
   CREATE TABLE events (
     session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
     line_no INTEGER NOT NULL,
     ts INTEGER NOT NULL,
     event TEXT NOT NULL,
     data TEXT NOT NULL,
     PRIMARY KEY (session_id, line_no)
   );
   CREATE TABLE episodes (
     id TEXT PRIMARY KEY,
     session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
     idx INTEGER NOT NULL,
     intent TEXT NOT NULL,
     outcome TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER NOT NULL,
     action_count INTEGER NOT NULL,
     useful_count INTEGER NOT NULL,
     data TEXT NOT NULL
   );
   CREATE INDEX episodes_session ON episodes(session_id, idx);
   CREATE TABLE runs (
     id TEXT PRIMARY KEY,
     script TEXT NOT NULL,
     scope TEXT NOT NULL,
     mode TEXT NOT NULL,
     status TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     params TEXT NOT NULL DEFAULT '{}',
     journal TEXT NOT NULL,
     error TEXT
   );
   CREATE INDEX runs_script ON runs(script, started_at);`,
  `CREATE TABLE suggestions (
     id TEXT PRIMARY KEY,
     cluster TEXT NOT NULL UNIQUE,
     episode_ids TEXT NOT NULL,
     intent TEXT NOT NULL,
     root TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'new',
     script TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
];

export type SuggestionStatus = 'new' | 'shown' | 'accepted' | 'dismissed';

export interface SuggestionRow {
  id: string;
  cluster: string;
  episodeIds: string[];
  intent: string;
  root: string;
  status: SuggestionStatus;
  script: string | null;
  createdAt: number;
  updatedAt: number;
}

function toSuggestion(r: Record<string, unknown>): SuggestionRow {
  return {
    id: String(r.id),
    cluster: String(r.cluster),
    episodeIds: JSON.parse(String(r.episode_ids)) as string[],
    intent: String(r.intent),
    root: String(r.root),
    status: String(r.status) as SuggestionStatus,
    script: r.script === null ? null : String(r.script),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

const MARKERS = [
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'requirements.txt',
  'Gemfile',
  'pom.xml',
  'build.gradle',
  'Makefile',
  'Dockerfile',
];

export interface SessionRow {
  id: string;
  cwd: string;
  root: string;
  startedAt: number;
  endedAt: number;
  prompts: number;
  actions: number;
  episodes: number;
}

export interface RunRow {
  id: string;
  script: string;
  scope: string;
  mode: string;
  status: string;
  startedAt: number;
  endedAt: number | null;
  params: Record<string, unknown>;
  journal: string;
  error: string | null;
}

export interface IngestReport {
  files: number;
  sessionsUpdated: number;
  linesAdded: number;
  malformed: number;
}

/** Parse complete JSONL lines; a trailing partial line (hook still writing) is left for later. */
export function parseJournal(text: string): {
  lines: { no: number; line: JournalLine }[];
  bytes: number;
  malformed: number;
} {
  const end = text.lastIndexOf('\n') + 1;
  const complete = text.slice(0, end);
  const out: { no: number; line: JournalLine }[] = [];
  let malformed = 0;
  complete.split('\n').forEach((raw, no) => {
    if (raw.trim() === '') return;
    try {
      const l = JSON.parse(raw) as JournalLine;
      if (typeof l.event === 'string' && typeof l.ts === 'number' && typeof l.session === 'string')
        out.push({ no, line: l });
      else malformed++;
    } catch {
      malformed++;
    }
  });
  return { lines: out, bytes: Buffer.byteLength(complete), malformed };
}

/** SQLite-backed index of sessions, episodes and runs. Journals stay the source of truth. */
export class Store {
  readonly db: DatabaseSync;

  readonly path: string;

  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    this.db = openDatabase(path);
    this.migrate();
  }

  private migrate(): void {
    const version = () =>
      (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version() >= MIGRATIONS.length) return;
    // Another rfx process may be migrating the same file: take the write lock first, then
    // read the version again, so each migration runs exactly once.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (let v = version(); v < MIGRATIONS.length; v++) {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  /** Ingest every journal in `dir`. Safe to run any number of times. */
  ingestAll(dir: string): IngestReport {
    const report: IngestReport = { files: 0, sessionsUpdated: 0, linesAdded: 0, malformed: 0 };
    if (!existsSync(dir)) return report;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      report.files++;
      const r = this.ingestFile(join(dir, name));
      if (r.updated) report.sessionsUpdated++;
      report.linesAdded += r.added;
      report.malformed += r.malformed;
    }
    return report;
  }

  /** Ingest one journal file; re-segments its session only when the file grew. */
  ingestFile(file: string): { updated: boolean; added: number; malformed: number } {
    const size = statSync(file).size;
    const prev = this.db
      .prepare('SELECT id, journal_bytes FROM sessions WHERE journal_file = ?')
      .get(file) as { id: string; journal_bytes: number } | undefined;
    if (prev && prev.journal_bytes === size) return { updated: false, added: 0, malformed: 0 };

    const { lines, bytes, malformed } = parseJournal(readFileSync(file, 'utf8'));
    if (lines.length === 0) return { updated: false, added: 0, malformed };
    const sessionId = lines[0]!.line.session;
    const cwd = lines[0]!.line.cwd;
    const root = findRepoRoot(cwd);
    const markers = MARKERS.filter((m) => existsSync(join(root, m)));

    return this.tx(() => {
      const ts = lines.map((l) => l.line.ts);
      this.db
        .prepare(
          `INSERT INTO sessions (id, cwd, root, started_at, ended_at, journal_file, journal_bytes, ingested_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET ended_at = excluded.ended_at, journal_bytes = excluded.journal_bytes,
             ingested_at = excluded.ingested_at, journal_file = excluded.journal_file`,
        )
        .run(sessionId, cwd, root, Math.min(...ts), Math.max(...ts), file, bytes, Date.now());
      const insert = this.db.prepare(
        'INSERT OR IGNORE INTO events (session_id, line_no, ts, event, data) VALUES (?, ?, ?, ?, ?)',
      );
      let added = 0;
      for (const { no, line } of lines) {
        const r = insert.run(sessionId, no, line.ts, line.event, JSON.stringify(line));
        added += Number(r.changes);
      }
      this.resegment(sessionId, root, markers);
      return { updated: true, added, malformed };
    });
  }

  private resegment(sessionId: string, root: string, markers: string[]): void {
    const rows = this.db
      .prepare('SELECT data FROM events WHERE session_id = ? ORDER BY line_no')
      .all(sessionId) as {
      data: string;
    }[];
    const lines = rows.map((r) => JSON.parse(r.data) as JournalLine);
    const episodes = segment(lines, { root, markers });
    // What Claude spent on each task, from Claude Code's own transcript (when it can be read).
    const transcript = lines.find(
      (l) => l.event === 'session-start' && typeof l.data.transcriptPath === 'string',
    )?.data.transcriptPath as string | undefined;
    if (transcript && episodes.length) {
      const messages = readTranscriptUsage(transcript);
      if (messages.length) {
        const usage = usageByWindow(
          messages,
          episodes.map((e) => e.startedAt),
        );
        episodes.forEach((e, i) => {
          if (usage[i]) e.baseline = usage[i];
        });
      }
    }
    this.db.prepare('DELETE FROM episodes WHERE session_id = ?').run(sessionId);
    const ins = this.db.prepare(
      `INSERT INTO episodes (id, session_id, idx, intent, outcome, started_at, ended_at, action_count, useful_count, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let actions = 0;
    let prompts = 0;
    for (const e of episodes) {
      actions += e.actions.length;
      prompts += e.prompts.length;
      const useful = e.actions.filter((a) => a.pruned === null).length;
      ins.run(
        e.id,
        sessionId,
        e.index,
        e.intent,
        e.outcome,
        e.startedAt,
        e.endedAt,
        e.actions.length,
        useful,
        JSON.stringify(e),
      );
    }
    this.db
      .prepare('UPDATE sessions SET prompts = ?, actions = ?, episodes = ? WHERE id = ?')
      .run(prompts, actions, episodes.length, sessionId);
  }

  listSessions(limit = 50): SessionRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, cwd, root, started_at, ended_at, prompts, actions, episodes FROM sessions
         ORDER BY started_at DESC LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map(toSession);
  }

  /** Find a session by full id or unique prefix. */
  findSession(idOrPrefix: string): SessionRow | null {
    const rows = this.db
      .prepare(
        `SELECT id, cwd, root, started_at, ended_at, prompts, actions, episodes FROM sessions
         WHERE id = ? OR id LIKE ? ESCAPE '\\' ORDER BY started_at DESC LIMIT 2`,
      )
      .all(idOrPrefix, `${idOrPrefix.replace(/[\\%_]/g, '\\$&')}%`) as Record<string, unknown>[];
    const exact = rows.find((r) => r.id === idOrPrefix);
    if (exact) return toSession(exact);
    return rows.length === 1 ? toSession(rows[0]!) : null;
  }

  episodes(sessionId: string): Episode[] {
    const rows = this.db
      .prepare('SELECT data FROM episodes WHERE session_id = ? ORDER BY idx')
      .all(sessionId) as {
      data: string;
    }[];
    return rows.map((r) => EpisodeSchema.parse(JSON.parse(r.data)));
  }

  /** The most recent episodes across all sessions, newest first. */
  episode(id: string): Episode | null {
    const r = this.db.prepare('SELECT data FROM episodes WHERE id = ?').get(id) as
      | { data: string }
      | undefined;
    return r ? EpisodeSchema.parse(JSON.parse(r.data)) : null;
  }

  /**
   * Insert or refresh a suggestion for a cluster. A dismissed or accepted suggestion keeps its
   * status, so a dismissed repeat never comes back.
   */
  upsertSuggestion(s: {
    id: string;
    cluster: string;
    episodeIds: string[];
    intent: string;
    root: string;
  }): SuggestionRow {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO suggestions (id, cluster, episode_ids, intent, root, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'new', ?, ?)
         ON CONFLICT(cluster) DO UPDATE SET episode_ids = excluded.episode_ids, intent = excluded.intent,
           updated_at = excluded.updated_at`,
      )
      .run(s.id, s.cluster, JSON.stringify(s.episodeIds), s.intent, s.root, now, now);
    return toSuggestion(
      this.db.prepare('SELECT * FROM suggestions WHERE cluster = ?').get(s.cluster) as Record<
        string,
        unknown
      >,
    );
  }

  suggestions(statuses: SuggestionStatus[] = ['new', 'shown']): SuggestionRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM suggestions WHERE status IN (${statuses.map(() => '?').join(', ')}) ORDER BY updated_at DESC`,
      )
      .all(...statuses) as Record<string, unknown>[];
    return rows.map(toSuggestion);
  }

  findSuggestion(idOrPrefix: string): SuggestionRow | null {
    const rows = this.db
      .prepare("SELECT * FROM suggestions WHERE id = ? OR id LIKE ? ESCAPE '\\' LIMIT 2")
      .all(idOrPrefix, `${idOrPrefix.replace(/[\\%_]/g, '\\$&')}%`) as Record<string, unknown>[];
    const exact = rows.find((r) => r.id === idOrPrefix);
    if (exact) return toSuggestion(exact);
    return rows.length === 1 ? toSuggestion(rows[0]!) : null;
  }

  setSuggestionStatus(id: string, status: SuggestionStatus, script: string | null = null): void {
    this.db
      .prepare(
        'UPDATE suggestions SET status = ?, script = COALESCE(?, script), updated_at = ? WHERE id = ?',
      )
      .run(status, script, Date.now(), id);
  }

  recentEpisodes(limit = 20): Episode[] {
    const rows = this.db
      .prepare('SELECT data FROM episodes ORDER BY ended_at DESC LIMIT ?')
      .all(limit) as {
      data: string;
    }[];
    return rows.map((r) => EpisodeSchema.parse(JSON.parse(r.data)));
  }

  /** Delete a session from the index and remove its journal file. */
  forgetSession(id: string, journalDir: string): boolean {
    const row = this.db.prepare('SELECT journal_file FROM sessions WHERE id = ?').get(id) as
      | { journal_file: string }
      | undefined;
    const file = row?.journal_file ?? join(journalDir, `${safeFileName(id)}.jsonl`);
    const existed = row !== undefined || existsSync(file);
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    rmSync(file, { force: true });
    return existed;
  }

  recordRun(run: RunRow): void {
    this.db
      .prepare(
        `INSERT INTO runs (id, script, scope, mode, status, started_at, ended_at, params, journal, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, ended_at = excluded.ended_at, error = excluded.error`,
      )
      .run(
        run.id,
        run.script,
        run.scope,
        run.mode,
        run.status,
        run.startedAt,
        run.endedAt,
        JSON.stringify(run.params),
        run.journal,
        run.error,
      );
  }

  listRuns(limit = 20): RunRow[] {
    const rows = this.db
      .prepare('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      script: String(r.script),
      scope: String(r.scope),
      mode: String(r.mode),
      status: String(r.status),
      startedAt: Number(r.started_at),
      endedAt: r.ended_at === null ? null : Number(r.ended_at),
      params: JSON.parse(String(r.params)) as Record<string, unknown>,
      journal: String(r.journal),
      error: r.error === null ? null : String(r.error),
    }));
  }
}

function toSession(r: Record<string, unknown>): SessionRow {
  return {
    id: String(r.id),
    cwd: String(r.cwd),
    root: String(r.root),
    startedAt: Number(r.started_at),
    endedAt: Number(r.ended_at),
    prompts: Number(r.prompts),
    actions: Number(r.actions),
    episodes: Number(r.episodes),
  };
}

/** Model calls in a transcript and in its subagents' transcripts (a folder named after it). */
export function readTranscriptUsage(file: string): TranscriptMessage[] {
  const out: TranscriptMessage[] = [];
  try {
    out.push(...transcriptMessages(readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
  const sub = join(file.replace(/\.jsonl$/, ''), 'subagents');
  try {
    for (const f of readdirSync(sub))
      if (f.endsWith('.jsonl')) out.push(...transcriptMessages(readFileSync(join(sub, f), 'utf8')));
  } catch {}
  return out.sort((a, b) => a.at - b.at);
}
