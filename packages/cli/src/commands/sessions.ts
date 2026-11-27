import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { homePaths } from '@reflex/core/home';
import type { Action } from '@reflex/core/ir';
import type { Ctx } from '../env.ts';
import { ago, c, clip, table } from '../format.ts';

export function listSessions(ctx: Ctx, opts: { limit?: number } = {}): number {
  const rows = ctx.store().listSessions(opts.limit ?? 20);
  if (ctx.json) {
    ctx.out(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (rows.length === 0) {
    ctx.out(
      'No sessions captured yet. Use Claude Code with the reflex plugin enabled, then run `rfx sessions` again.',
    );
    return 0;
  }
  const body = rows.map((s) => [
    c.cyan(s.id.slice(0, 8)),
    clip(basename(s.root) || s.root, 24),
    ago(s.startedAt),
    `${s.prompts} prompt${s.prompts === 1 ? '' : 's'}`,
    `${s.actions} action${s.actions === 1 ? '' : 's'}`,
  ]);
  ctx.out(
    table([
      [c.dim('SESSION'), c.dim('REPO'), c.dim('STARTED'), c.dim('PROMPTS'), c.dim('ACTIONS')],
      ...body,
    ]),
  );
  return 0;
}

function describe(a: Action): string {
  switch (a.kind) {
    case 'shell':
      return String(a.args.command ?? '');
    case 'read':
    case 'write':
      return String(a.args.path ?? '');
    case 'edit': {
      const hunks = Array.isArray(a.args.hunks) ? a.args.hunks.length : 1;
      return `${a.args.path ?? ''} (${hunks} change${hunks === 1 ? '' : 's'})`;
    }
    case 'search':
      return String(a.args.pattern ?? a.args.query ?? '');
    default:
      return a.tool;
  }
}

export function showSession(ctx: Ctx, id: string): number {
  const store = ctx.store();
  const s = store.findSession(id);
  if (!s) {
    ctx.err(`No session matches "${id}". Run \`rfx sessions\` to list them.`);
    return 1;
  }
  const episodes = store.episodes(s.id);
  if (ctx.json) {
    ctx.out(JSON.stringify({ session: s, episodes }, null, 2));
    return 0;
  }
  ctx.out(`${c.bold(s.id)}  ${c.dim(s.root)}  ${ago(s.startedAt)}`);
  for (const e of episodes) {
    const kept = e.actions.filter((a) => a.pruned === null).length;
    ctx.out('');
    ctx.out(
      `${c.bold(`#${e.index}`)} ${clip(e.intent || '(no prompt)', 90)}  ${c.dim(`${e.outcome}, ${kept}/${e.actions.length} steps kept`)}`,
    );
    for (const a of e.actions) {
      const mark = a.pruned === null ? (a.failed ? c.red('x') : c.green('•')) : c.dim('-');
      const why = a.pruned ? c.dim(` (${a.pruned})`) : '';
      const line = `  ${mark} ${a.kind.padEnd(6)} ${clip(describe(a), 70)} ${c.dim(a.effect)}${why}`;
      ctx.out(a.pruned ? c.dim(line) : line);
    }
  }
  return 0;
}

export function pauseCapture(ctx: Ctx): number {
  const p = homePaths(ctx.env);
  mkdirSync(p.root, { recursive: true });
  writeFileSync(p.pausedFlag, `${new Date().toISOString()}\n`);
  ctx.out(
    ctx.json ? JSON.stringify({ paused: true }) : 'Capture paused. `rfx resume` turns it back on.',
  );
  return 0;
}

export function resumeCapture(ctx: Ctx): number {
  const p = homePaths(ctx.env);
  const was = existsSync(p.pausedFlag);
  rmSync(p.pausedFlag, { force: true });
  ctx.out(
    ctx.json
      ? JSON.stringify({ paused: false })
      : was
        ? 'Capture resumed.'
        : 'Capture was not paused.',
  );
  return 0;
}

export function forgetSession(ctx: Ctx, id: string): number {
  const store = ctx.store();
  const s = store.findSession(id);
  const target = s?.id ?? id;
  const removed = store.forgetSession(target, homePaths(ctx.env).journal);
  if (!removed) {
    ctx.err(`No session matches "${id}".`);
    return 1;
  }
  ctx.out(
    ctx.json
      ? JSON.stringify({ forgotten: target })
      : `Forgot session ${target} (journal and index entries deleted).`,
  );
  return 0;
}
