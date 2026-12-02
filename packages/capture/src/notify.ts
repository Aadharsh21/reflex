import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { homePaths } from '@reflex/core/home';

/**
 * Suggestion hand-off between `rfx` (which detects repeats with SQLite and the compiler) and
 * the hooks (which must stay fast and dependency-free). `rfx` writes `suggestions.json`; the
 * Stop hook reads it, shows at most one line per suggestion, and appends the id to
 * `suggestions-shown.log`, which `rfx` folds back into its database on the next refresh.
 */

export interface SuggestionFileItem {
  id: string;
  root: string;
  intent: string;
  count: number;
}

export interface SuggestionFile {
  updatedAt: number;
  items: SuggestionFileItem[];
}

export function suggestionPaths(env: NodeJS.ProcessEnv = process.env) {
  const root = homePaths(env).root;
  return { file: join(root, 'suggestions.json'), shown: join(root, 'suggestions-shown.log') };
}

export function readSuggestionFile(env: NodeJS.ProcessEnv = process.env): SuggestionFile {
  try {
    return JSON.parse(readFileSync(suggestionPaths(env).file, 'utf8')) as SuggestionFile;
  } catch {
    return { updatedAt: 0, items: [] };
  }
}

export function shownIds(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const p = suggestionPaths(env).shown;
  if (!existsSync(p)) return new Set();
  return new Set(readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean));
}

const norm = (p: string) => {
  // macOS reports /var/... in one place and /private/var/... in another, and Windows may use
  // short 8.3 names. Resolve the deepest folder that exists and keep the rest as written.
  let real = p;
  for (let head = p, tail = ''; ; ) {
    try {
      real = join(realpathSync.native(head), tail);
      break;
    } catch {
      const up = dirname(head);
      if (up === head) break;
      tail = join(basename(head), tail);
      head = up;
    }
  }
  const s = real.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};

/** The first suggestion for this folder (or a global one) that has not been shown yet. */
export function pendingSuggestion(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): SuggestionFileItem | null {
  const shown = shownIds(env);
  const here = norm(cwd);
  for (const item of readSuggestionFile(env).items) {
    if (shown.has(item.id)) continue;
    const root = item.root === '*' ? '*' : norm(item.root);
    if (root === '*' || here === root || here.startsWith(`${root}/`)) return item;
  }
  return null;
}

export function markShown(id: string, env: NodeJS.ProcessEnv = process.env): void {
  appendFileSync(suggestionPaths(env).shown, `${id}\n`);
}

export function suggestionLine(item: SuggestionFileItem): string {
  const intent = item.intent.length > 60 ? `${item.intent.slice(0, 59)}…` : item.intent;
  return `Reflex: you've done "${intent}" ${item.count} times. Save it as a script: rfx accept ${item.id} (or rfx dismiss ${item.id})`;
}

/** True when suggestions were refreshed less than `ms` ago. */
export function refreshedRecently(ms: number, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return Date.now() - statSync(suggestionPaths(env).file).mtimeMs < ms;
  } catch {
    return false;
  }
}

interface HeldLine {
  runId: string;
  script: string;
  event: string;
  root: string;
  preview: string;
  at: number;
}

/**
 * Triggered runs that stopped before an external effect (written by `rfx trigger`), for this
 * repo, from the last day, not yet mentioned. Each is mentioned once (shared shown log).
 */
export function pendingHeld(cwd: string, env: NodeJS.ProcessEnv = process.env): HeldLine[] {
  const file = join(homePaths(env).root, 'held.jsonl');
  if (!existsSync(file)) return [];
  const shown = shownIds(env);
  const here = norm(cwd);
  const out: HeldLine[] = [];
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    try {
      const h = JSON.parse(line) as HeldLine;
      const root = norm(h.root);
      if (shown.has(h.runId) || Date.now() - h.at > 86_400_000) continue;
      if (here === root || here.startsWith(`${root}/`)) out.push(h);
    } catch {}
  }
  return out;
}

export function heldLine(h: HeldLine): string {
  return `Reflex: ${h.script} (from ${h.event}) is waiting to ${h.preview}. Finish it: rfx resume ${h.runId} --yes`;
}

/** True if this repo has a `claude:stop` trigger (read on every Stop, so kept cheap). */
export function hasStopTrigger(root: string): boolean {
  const file = join(root, '.reflex', 'triggers.json');
  if (!existsSync(file)) return false;
  try {
    const t = JSON.parse(readFileSync(file, 'utf8')) as { triggers?: { event?: string }[] };
    return (t.triggers ?? []).some((x) => x.event === 'claude:stop');
  } catch {
    return false;
  }
}
