import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { capture } from '@reflex/capture';
import { answerImportOffer } from '@reflex/capture/offer';
import { readTranscript } from '@reflex/capture/transcript';
import { homePaths, safeFileName } from '@reflex/core/home';
import type { Ctx } from '../env.ts';
import { c, clip } from '../format.ts';
import { showSomethingUseful } from '../starter.ts';
import { printSuggestions, refreshSuggestions } from './suggest.ts';

export interface ImportOptions {
  days?: string;
  here?: boolean;
  dryRun?: boolean;
  /** Also read sessions written to in the last few minutes (normally skipped as still open). */
  active?: boolean;
  /** Import nothing, and stop offering to. */
  never?: boolean;
}

/** Claude Code's config folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export function claudeDir(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR || join(env.HOME || env.USERPROFILE || homedir(), '.claude');
}

/** Main-session transcripts only: subagent transcripts live one folder deeper. */
export function listTranscripts(env: NodeJS.ProcessEnv): { file: string; mtimeMs: number }[] {
  const projects = join(claudeDir(env), 'projects');
  if (!existsSync(projects)) return [];
  const out: { file: string; mtimeMs: number }[] = [];
  for (const project of readdirSync(projects, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = join(projects, project.name);
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const file = join(dir, f.name);
      out.push({ file, mtimeMs: statSync(file).mtimeMs });
    }
  }
  return out.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

/** The commit that was checked out when a past prompt was sent, as close as git can tell. */
function commitAt(cwd: string, ts: number, cache: Map<string, string | null>): string | null {
  const key = `${cwd}\0${Math.floor(ts / 1000)}`;
  if (cache.has(key)) return cache.get(key)!;
  let head: string | null = null;
  if (existsSync(cwd)) {
    const r = spawnSync('git', ['rev-list', '-1', `--before=@${Math.floor(ts / 1000)}`, 'HEAD'], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000,
    });
    if (r.status === 0 && /^[0-9a-f]{40}$/.test(r.stdout.trim())) head = r.stdout.trim();
  }
  cache.set(key, head);
  return head;
}

function gitRoot(cwd: string): string | null {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

const inside = (dir: string, root: string) => {
  const rel = relative(root, dir);
  return rel === '' || (!rel.startsWith('..') && !/^[a-zA-Z]:/.test(rel));
};

/**
 * Read past Claude Code sessions from this machine into the journal, so repeats you did before
 * Reflex was installed become suggestions. Each transcript goes through the same capture path
 * as a live hook (redaction, `.reflexignore`, size limits), stays local, and is read once:
 * sessions Reflex already has (captured live or imported before) are skipped.
 */
export async function importCommand(ctx: Ctx, opts: ImportOptions): Promise<number> {
  if (opts.never) {
    answerImportOffer('declined', ctx.env);
    ctx.out(
      ctx.json
        ? JSON.stringify({ declined: true })
        : 'Reflex will not ask again, and read nothing. `rfx import` still works if you change your mind.',
    );
    return 0;
  }
  const days = opts.days === undefined ? 30 : Number(opts.days);
  if (!Number.isFinite(days) || days <= 0) {
    ctx.err('--days takes a positive number.');
    return 1;
  }
  const now = Date.now();
  const since = now - days * 86_400_000;
  const idle = opts.active ? 0 : 10 * 60_000;
  const root = opts.here ? (gitRoot(ctx.cwd) ?? ctx.cwd) : null;
  const paths = homePaths(ctx.env);
  const cache = new Map<string, string | null>();
  const tally = { sessions: 0, tasks: 0, known: 0, ignored: 0, open: 0, empty: 0, other: 0 };
  let unreadable = 0;

  const files = listTranscripts(ctx.env);
  for (const { file, mtimeMs } of files) {
    if (mtimeMs < since) continue;
    if (now - mtimeMs < idle) {
      tally.open++;
      continue;
    }
    let read: ReturnType<typeof readTranscript>;
    try {
      read = readTranscript(readFileSync(file, 'utf8'), file);
    } catch {
      unreadable++;
      continue;
    }
    if (!read.session || !read.cwd || read.prompts === 0) {
      tally.empty++;
      continue;
    }
    if (root && !inside(read.cwd, root)) {
      tally.other++;
      continue;
    }
    if (existsSync(join(paths.journal, `${safeFileName(read.session)}.jsonl`))) {
      tally.known++;
      continue;
    }
    if (opts.dryRun) {
      tally.sessions++;
      tally.tasks += read.prompts;
      continue;
    }
    let head: string | null = null;
    let ignored = false;
    for (const e of read.events) {
      if (e.event === 'user-prompt-submit') head = commitAt(read.cwd, e.ts, cache);
      const r = capture(e.event, JSON.stringify(e.payload), {
        env: ctx.env,
        now: e.ts,
        gitHead: head,
      });
      if (r.status === 'skipped' && r.reason === 'paused') {
        ctx.err('Capture is paused (`rfx resume` to turn it back on). Nothing imported.');
        return 1;
      }
      if (r.status === 'skipped' && r.reason === 'ignored-repo') {
        ignored = true;
        break;
      }
    }
    if (ignored) {
      tally.ignored++;
      continue;
    }
    tally.sessions++;
    tally.tasks += read.prompts;
  }

  const skipped = [
    tally.known && `${tally.known} already known`,
    tally.open && `${tally.open} still open`,
    tally.ignored && `${tally.ignored} in ignored repos`,
    tally.other && `${tally.other} in other repos`,
    unreadable && `${unreadable} unreadable`,
  ].filter(Boolean);

  if (opts.dryRun) {
    if (ctx.json) ctx.out(JSON.stringify({ dryRun: true, ...tally, unreadable }));
    else
      ctx.out(
        `Would import ${tally.sessions} past sessions (${tally.tasks} tasks) from the last ${days} days${skipped.length ? `; skipping ${skipped.join(', ')}` : ''}.`,
      );
    return 0;
  }
  answerImportOffer('imported', ctx.env);
  // The task done most often first: that is the one worth saving.
  const suggestions = refreshSuggestions(ctx).sort(
    (a, b) => b.episodeIds.length - a.episodeIds.length,
  );
  if (ctx.json) {
    ctx.out(JSON.stringify({ ...tally, unreadable, suggestions }, null, 2));
    return 0;
  }
  ctx.out(
    `Imported ${tally.sessions} past sessions (${tally.tasks} tasks) from the last ${days} days${skipped.length ? `; skipped ${skipped.join(', ')}` : ''}.`,
  );
  if (files.length === 0)
    ctx.out(c.dim(`No Claude Code history found in ${join(claudeDir(ctx.env), 'projects')}.`));
  ctx.out('');
  const top = suggestions[0];
  if (top) {
    ctx.out(
      `You did "${clip(top.intent, 60)}" ${top.episodeIds.length} times. Save it as a script: rfx accept ${top.id}`,
    );
    ctx.out('');
  }
  printSuggestions(ctx, suggestions);
  if (!top) await showSomethingUseful(ctx);
  return 0;
}
