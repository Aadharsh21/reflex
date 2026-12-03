// SessionStart: hand Claude the project snapshot that `rfx run context` saved, so a new session
// starts knowing the stack, commands and layout instead of exploring for them. Opt-in by
// existence: nothing is injected until the user has run `context` once in the repo. Reads
// files only (no git process), so it stays well inside the hook latency budget.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { findRepoRoot } from '@reflex/core/paths';

export const CONTEXT_FILE = '.reflex/out/context.json';
const MAX_CHARS = 3000;
const MAX_AGE_MS = 24 * 3_600_000;

export interface SessionContext {
  /** Text for `additionalContext`. */
  text: string;
  /** The saved snapshot no longer matches the repository: refresh it. */
  stale: boolean;
  root: string;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** The git directory of a work tree (`.git` may be a file pointing elsewhere, in worktrees). */
function gitDir(root: string): string | null {
  const dotGit = join(root, '.git');
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
  } catch {
    return null;
  }
  const m = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? '');
  if (!m) return null;
  const p = m[1]!.trim();
  return isAbsolute(p) ? p : resolve(root, p);
}

/** HEAD's commit and branch, read from the git directory (loose refs, then packed-refs). */
export function readHead(root: string): { sha: string | null; branch: string | null } {
  const dir = gitDir(root);
  if (!dir) return { sha: null, branch: null };
  const head = (readText(join(dir, 'HEAD')) ?? '').trim();
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  if (!ref) return { sha: /^[0-9a-f]{40,64}$/.test(head) ? head : null, branch: null };
  const branch = ref.replace(/^refs\/heads\//, '');
  // In a linked worktree, branch refs live in the common directory.
  const common = (readText(join(dir, 'commondir')) ?? '').trim();
  const dirs = [dir, ...(common ? [isAbsolute(common) ? common : resolve(dir, common)] : [])];
  for (const d of dirs) {
    const loose = (readText(join(d, ref)) ?? '').trim();
    if (/^[0-9a-f]{40,64}$/.test(loose)) return { sha: loose, branch };
  }
  for (const d of dirs) {
    for (const line of (readText(join(d, 'packed-refs')) ?? '').split('\n')) {
      const [sha, name] = line.trim().split(' ');
      if (name === ref && sha && /^[0-9a-f]{40,64}$/.test(sha)) return { sha, branch };
    }
  }
  return { sha: null, branch };
}

/**
 * What to tell Claude at session start, or null when there is nothing to say: no snapshot yet,
 * a resumed session (it already has it), or turned off with REFLEX_CONTEXT=off.
 */
export function sessionContext(
  payload: { cwd?: unknown; source?: unknown },
  opts: { now?: number; env?: NodeJS.ProcessEnv } = {},
): SessionContext | null {
  const env = opts.env ?? process.env;
  if (env.REFLEX_CONTEXT === 'off' || payload.source === 'resume') return null;
  const cwd = typeof payload.cwd === 'string' ? payload.cwd : process.cwd();
  const root = findRepoRoot(cwd);
  const raw = readText(join(root, CONTEXT_FILE));
  if (!raw) return null;
  let saved: { head?: unknown; at?: unknown; summary?: unknown };
  try {
    saved = JSON.parse(raw) as typeof saved;
  } catch {
    return null;
  }
  if (typeof saved.summary !== 'string' || !saved.summary.trim()) return null;
  const now = opts.now ?? Date.now();
  const at = typeof saved.at === 'string' ? Date.parse(saved.at) : Number.NaN;
  const head = readHead(root);
  const moved = typeof saved.head === 'string' && head.sha !== null && head.sha !== saved.head;
  const old = Number.isNaN(at) || now - at > MAX_AGE_MS;
  const lines = [saved.summary.trim()];
  if (head.branch)
    lines.push(`- Current branch: ${head.branch}${head.sha ? ` at ${head.sha.slice(0, 7)}` : ''}.`);
  if (moved)
    lines.push(
      '- The repository has new commits since this snapshot; a fresh one is being written to .reflex/out/context.md.',
    );
  let text = lines.join('\n');
  if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS - 1)}…`;
  return { text, stale: moved || old, root };
}

/** Whether a refresh started in the last few minutes (so parallel sessions start one). */
export function refreshedWithin(root: string, ms: number, now = Date.now()): boolean {
  try {
    return now - statSync(join(root, '.reflex/out/context.refresh')).mtimeMs < ms;
  } catch {
    return false;
  }
}

/** The scripts to rerun for a stale snapshot: context, and repo-map when the user made one. */
export function refreshScripts(root: string): string[] {
  return ['context', ...(existsSync(join(root, '.reflex/out/repo-map.md')) ? ['repo-map'] : [])];
}
