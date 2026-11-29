import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { compileGlobs, matchesAny } from '@reflex/core/glob';
import { sha256 } from '@reflex/core/hash';
import { homePaths, isInternal, safeFileName } from '@reflex/core/home';
import {
  HOOK_EVENTS,
  type HookEvent,
  JOURNAL_VERSION,
  type JournalLine,
  type TruncatedText,
} from '@reflex/core/journal';
import { Redactor } from '@reflex/core/redact';

/** Strings longer than this are stored as a digest with head and tail. */
export const DEFAULT_MAX_TEXT = 16 * 1024;
const HEAD = 4 * 1024;
const TAIL = 2 * 1024;

export interface CaptureOptions {
  env?: NodeJS.ProcessEnv;
  now?: number;
  maxText?: number;
  /** The commit the task started from, when known better than `.git/HEAD` now (history import). */
  gitHead?: string | null;
}

export type CaptureResult =
  | { status: 'written'; file: string; line: JournalLine }
  | {
      status: 'skipped';
      reason: 'internal' | 'paused' | 'ignored-repo' | 'bad-input' | 'unknown-event';
    };

export function isHookEvent(x: string): x is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(x);
}

function truncate(s: string, max: number): string | TruncatedText {
  if (s.length <= max) return s;
  return {
    truncated: true,
    sha256: sha256(s),
    bytes: Buffer.byteLength(s),
    head: s.slice(0, HEAD),
    tail: s.slice(-TAIL),
  };
}

/** Replace every long string in a JSON value with a digest. */
export function limitSize(value: unknown, max = DEFAULT_MAX_TEXT): unknown {
  if (typeof value === 'string') return truncate(value, max);
  if (Array.isArray(value)) return value.map((v) => limitSize(v, max));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = limitSize(v, max);
    return out;
  }
  return value;
}

interface IgnoreRules {
  root: string;
  all: boolean;
  match: (absOrRel: string) => boolean;
}

/** Find the nearest `.reflexignore` between `cwd` and the repository root. */
export function loadIgnore(cwd: string): IgnoreRules | null {
  let dir = cwd;
  for (let depth = 0; depth < 32; depth++) {
    const file = join(dir, '.reflexignore');
    if (existsSync(file)) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      const all = lines.some((l) => ['*', '/', '**', '/*', '/**'].includes(l.trim()));
      const globs = compileGlobs(lines);
      const root = dir;
      return {
        root,
        all,
        match: (p) => {
          const rel = relative(root, isAbsolute(p) ? p : join(cwd, p));
          if (rel.startsWith('..')) return false;
          return matchesAny(rel.replace(/\\/g, '/'), globs);
        },
      };
    }
    if (existsSync(join(dir, '.git'))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function pathsIn(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ['file_path', 'path', 'notebook_path']) {
    const v = input[k];
    if (typeof v === 'string') out.push(v);
  }
  const cmd = input.command;
  if (typeof cmd === 'string') {
    for (const tok of cmd.split(/[\s"'=]+/)) if (/[\\/.]/.test(tok)) out.push(tok);
  }
  return out;
}

/** Read `.git/HEAD` without spawning git (hooks must stay fast). */
export function readGitHead(cwd: string): string | null {
  let dir = cwd;
  for (let i = 0; i < 32; i++) {
    const head = join(dir, '.git', 'HEAD');
    if (existsSync(head)) {
      try {
        const ref = readFileSync(head, 'utf8').trim();
        if (!ref.startsWith('ref: ')) return ref;
        const refFile = join(dir, '.git', ref.slice(5));
        return existsSync(refFile) ? readFileSync(refFile, 'utf8').trim() : ref.slice(5);
      } catch {
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function eventData(
  event: HookEvent,
  p: Record<string, unknown>,
  head: () => string | null,
): Record<string, unknown> {
  switch (event) {
    case 'session-start':
      return {
        source: str(p.source),
        model: p.model,
        gitHead: head(),
        transcriptPath: str(p.transcript_path),
      };
    case 'user-prompt-submit':
      // The commit each task starts from, so verification can rebuild that state.
      return { prompt: str(p.prompt) ?? '', gitHead: head() };
    case 'post-tool-use':
      return {
        tool: str(p.tool_name) ?? 'unknown',
        toolUseId: str(p.tool_use_id),
        input: p.tool_input ?? {},
        response: p.tool_response ?? null,
        durationMs: typeof p.duration_ms === 'number' ? p.duration_ms : undefined,
      };
    case 'post-tool-use-failure':
      return {
        tool: str(p.tool_name) ?? 'unknown',
        toolUseId: str(p.tool_use_id),
        input: p.tool_input ?? {},
        error: p.error ?? p.tool_response ?? null,
        interrupted: p.is_interrupt === true ? true : undefined,
      };
    case 'stop':
      return {
        lastAssistantMessage: str(p.last_assistant_message),
        stopHookActive: p.stop_hook_active === true,
      };
    case 'session-end':
      return { reason: str(p.reason) };
  }
}

/**
 * Turn one hook payload into one redacted journal line and append it.
 * Pure file IO: no SQLite, no network, no child processes.
 */
export function capture(eventArg: string, raw: string, opts: CaptureOptions = {}): CaptureResult {
  const env = opts.env ?? process.env;
  if (isInternal(env)) return { status: 'skipped', reason: 'internal' };
  if (!isHookEvent(eventArg)) return { status: 'skipped', reason: 'unknown-event' };
  const paths = homePaths(env);
  if (existsSync(paths.pausedFlag)) return { status: 'skipped', reason: 'paused' };

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('not an object');
    payload = parsed as Record<string, unknown>;
  } catch {
    return { status: 'skipped', reason: 'bad-input' };
  }
  const session = str(payload.session_id) ?? 'unknown-session';
  const cwd = str(payload.cwd) ?? process.cwd();

  const ignore = loadIgnore(cwd);
  if (ignore?.all) return { status: 'skipped', reason: 'ignored-repo' };

  let data = eventData(eventArg, payload, () =>
    opts.gitHead !== undefined ? opts.gitHead : readGitHead(cwd),
  );
  const input = data.input;
  if (
    ignore &&
    input &&
    typeof input === 'object' &&
    pathsIn(input as Record<string, unknown>).some(ignore.match)
  ) {
    data = { tool: data.tool, toolUseId: data.toolUseId, ignored: true };
  }

  const redactor = new Redactor({ env });
  const filePath =
    input && typeof input === 'object'
      ? str((input as Record<string, unknown>).file_path)
      : undefined;
  const redacted = redactor.redactValue(data, filePath) as Record<string, unknown>;
  const limited = limitSize(redacted, opts.maxText) as Record<string, unknown>;
  if (redactor.count > 0) limited.redactions = redactor.count;

  const line: JournalLine = {
    v: JOURNAL_VERSION,
    ts: opts.now ?? Date.now(),
    event: eventArg,
    session,
    cwd,
    data: limited,
  };
  const file = join(paths.journal, `${safeFileName(session)}.jsonl`);
  const text = `${JSON.stringify(line)}\n`;
  try {
    appendFileSync(file, text);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    mkdirSync(paths.journal, { recursive: true });
    appendFileSync(file, text);
  }
  return { status: 'written', file, line };
}
