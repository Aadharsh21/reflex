import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { compileGlob } from '@reflex/core/glob';
import { newId } from '@reflex/core/hash';
import { homePaths } from '@reflex/core/home';
import { findRepoRoot } from '@reflex/core/paths';
import { runCommand } from './commands/scripts.ts';
import type { Ctx } from './env.ts';
import { c } from './format.ts';
import { writeLauncher } from './launcher.ts';
import { findScript } from './library.ts';

/**
 * Triggers (F8.2): run a script when something happens.
 * - `git:<hook>`: a git hook in this repo (opt-in, installed by `rfx on`).
 * - `file:<glob>`: a matching file changed, while `rfx watch` runs.
 * - `schedule:<cron>`: five-field cron in local time, while `rfx watch` runs.
 * - `claude:stop`: Claude Code finished a turn in this repo (the Stop hook).
 * Triggered runs are unattended: nobody can confirm, so an external effect holds the run and
 * the next Claude Code turn (or `rfx triggers`) says how to finish it. No healing, no prompts.
 */

export type TriggerEvent =
  | `git:${string}`
  | `file:${string}`
  | `schedule:${string}`
  | 'claude:stop';

export interface Trigger {
  id: string;
  event: TriggerEvent;
  script: string;
  args: string[];
  createdAt: number;
}

const GIT_HOOKS = new Set([
  'post-commit',
  'post-merge',
  'post-checkout',
  'post-rewrite',
  'pre-commit',
  'pre-push',
]);

export function triggersFile(root: string): string {
  return join(root, '.reflex', 'triggers.json');
}

export function readTriggers(root: string): Trigger[] {
  try {
    const t = JSON.parse(readFileSync(triggersFile(root), 'utf8')) as { triggers?: Trigger[] };
    return Array.isArray(t.triggers) ? t.triggers : [];
  } catch {
    return [];
  }
}

function writeTriggers(root: string, triggers: Trigger[]): void {
  mkdirSync(join(root, '.reflex'), { recursive: true });
  writeFileSync(triggersFile(root), `${JSON.stringify({ triggers }, null, 2)}\n`);
}

/** Parse what the user typed after `rfx on`. Returns an error message for anything else. */
export function parseEvent(raw: string): { event: TriggerEvent } | { error: string } {
  const [kind, ...rest] = raw.split(':');
  const arg = rest.join(':');
  if (kind === 'git') {
    if (!GIT_HOOKS.has(arg))
      return {
        error: `Git trigger must be one of: ${[...GIT_HOOKS].map((h) => `git:${h}`).join(', ')}`,
      };
    return { event: `git:${arg}` };
  }
  if (kind === 'file')
    return arg ? { event: `file:${arg}` } : { error: 'file: needs a glob, like file:src/**/*.ts' };
  if (kind === 'schedule') {
    const err = cronError(arg);
    return err ? { error: `schedule: ${err}` } : { event: `schedule:${arg.trim()}` };
  }
  if (raw === 'claude:stop') return { event: 'claude:stop' };
  return { error: 'Events: git:<hook>, file:<glob>, schedule:"<cron>", claude:stop' };
}

// ---- cron ------------------------------------------------------------------------------

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

function field(spec: string, [lo, hi]: [number, number]): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[4] ? Number(m[4]) : 1;
    const from = m[1] === '*' ? lo : Number(m[2]);
    const to = m[1] === '*' ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : from;
    if (step < 1 || from < lo || to > hi || from > to) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

export function cronError(expr: string): string | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return 'needs five fields: minute hour day-of-month month day-of-week';
  const names = ['minute', 'hour', 'day of month', 'month', 'day of week'];
  for (let i = 0; i < 5; i++)
    if (!field(parts[i]!, RANGES[i]!)) return `bad ${names[i]} "${parts[i]}"`;
  return null;
}

/** Does a five-field cron expression match this minute (local time)? */
export function cronMatches(expr: string, d: Date): boolean {
  const parts = expr.trim().split(/\s+/);
  const f = parts.map((p, i) => field(p, RANGES[i]!));
  if (f.some((x) => x === null)) return false;
  const [min, hour, dom, mon, dow] = f as Set<number>[];
  const day = d.getDay();
  const domHit = dom!.has(d.getDate());
  const dowHit = dow!.has(day) || (day === 0 && dow!.has(7));
  // Standard cron: if both day fields are restricted, either may match.
  const dayHit = parts[2] !== '*' && parts[4] !== '*' ? domHit || dowHit : domHit && dowHit;
  return (
    min!.has(d.getMinutes()) && hour!.has(d.getHours()) && mon!.has(d.getMonth() + 1) && dayHit
  );
}

// ---- git hooks -------------------------------------------------------------------------

const BEGIN = '# >>> reflex (managed by `rfx on`; remove with `rfx off`)';
const END = '# <<< reflex';

function hooksDir(root: string): string {
  const r = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: root, encoding: 'utf8' });
  const p = r.status === 0 ? r.stdout.trim() : join('.git', 'hooks');
  return isAbsolute(p) ? p : join(root, p);
}

/** Install (or refresh) the Reflex block in a git hook, keeping anything else in it. */
export function installGitHook(root: string, hook: string, rfx: string): string {
  const dir = hooksDir(root);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, hook);
  const q = (s: string) => `"${s.replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
  // Never blocks git: runs in the background and always exits 0.
  const block = `${BEGIN}\n${q(process.execPath)} ${q(rfx)} trigger git:${hook} >/dev/null 2>&1 &\n${END}`;
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '#!/bin/sh\n';
  const start = text.indexOf(BEGIN);
  if (start >= 0) {
    const end = text.indexOf(END, start);
    text = text.slice(0, start) + block + text.slice(end + END.length);
  } else text = `${text.replace(/\s*$/, '')}\n${block}\n`;
  writeFileSync(file, text);
  chmodSync(file, 0o755);
  return file;
}

export function removeGitHook(root: string, hook: string): void {
  const file = join(hooksDir(root), hook);
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf(BEGIN);
  if (start < 0) return;
  const end = text.indexOf(END, start);
  writeFileSync(file, text.slice(0, start).replace(/\n$/, '') + text.slice(end + END.length));
}

// ---- commands --------------------------------------------------------------------------

/** `rfx on <event> run <script> [--param value...]` */
export function onCommand(ctx: Ctx, rawEvent: string, words: string[]): number {
  const parsed = parseEvent(rawEvent);
  if ('error' in parsed) {
    ctx.err(parsed.error);
    return 1;
  }
  const event = parsed.event;
  const [verb, script, ...args] = words;
  if (verb !== 'run' || !script) {
    ctx.err('Usage: rfx on <event> run <script> [--param value]');
    return 1;
  }
  if (!findScript(script, ctx.cwd, ctx.env)) {
    ctx.err(`No script named "${script}". \`rfx list\` shows your scripts.`);
    return 1;
  }
  const root = findRepoRoot(ctx.cwd);
  const triggers = readTriggers(root);
  const t: Trigger = {
    id: newId('t_').slice(0, 10),
    event,
    script,
    args,
    createdAt: Date.now(),
  };
  writeTriggers(root, [...triggers, t]);
  let how = '';
  if (event.startsWith('git:')) {
    const file = installGitHook(root, event.slice(4), writeLauncher(ctx.env));
    how = `installed in ${relative(root, file).replace(/\\/g, '/')}`;
  } else if (event.startsWith('file:') || event.startsWith('schedule:'))
    how = 'fires while `rfx watch` is running in this repo';
  else how = 'fires when Claude Code finishes a turn in this repo';
  if (ctx.json) ctx.out(JSON.stringify(t));
  else {
    ctx.out(
      `${c.green('✓')} ${c.bold(t.id)} on ${event} run ${script}${args.length ? ` ${args.join(' ')}` : ''}`,
    );
    ctx.out(c.dim(`  ${how}. Unattended runs never push or publish: they wait for you.`));
  }
  return 0;
}

/** `rfx off <id>` */
export function offCommand(ctx: Ctx, id: string): number {
  const root = findRepoRoot(ctx.cwd);
  const triggers = readTriggers(root);
  const t = triggers.find((x) => x.id === id);
  if (!t) {
    ctx.err(`No trigger ${id}. \`rfx triggers\` lists them.`);
    return 1;
  }
  const left = triggers.filter((x) => x.id !== id);
  writeTriggers(root, left);
  if (t.event.startsWith('git:') && !left.some((x) => x.event === t.event))
    removeGitHook(root, t.event.slice(4));
  ctx.out(`Removed ${id}.`);
  return 0;
}

/** `rfx triggers`: what is set up here, and what is waiting for you. */
export function triggersCommand(ctx: Ctx): number {
  const root = findRepoRoot(ctx.cwd);
  const list = readTriggers(root);
  const held = heldRuns(ctx).filter((h) => samePath(h.root, root));
  if (ctx.json) {
    ctx.out(JSON.stringify({ triggers: list, held }, null, 2));
    return 0;
  }
  if (list.length === 0)
    ctx.out('No triggers here. Example: rfx on git:post-commit run changelog-draft');
  for (const t of list)
    ctx.out(`${c.bold(t.id)}  ${t.event}  run ${t.script} ${t.args.join(' ')}`.trimEnd());
  for (const h of held)
    ctx.out(
      c.yellow(
        `waiting: ${h.script} (from ${h.event}) wants to ${h.preview}. Finish it: rfx resume ${h.runId} --yes`,
      ),
    );
  return 0;
}

// ---- firing ----------------------------------------------------------------------------

export interface HeldRun {
  runId: string;
  script: string;
  event: string;
  root: string;
  preview: string;
  at: number;
}

/**
 * The same folder, however it was spelled: a git hook on Windows may report a short (8.3) or
 * differently cased path for the repo the terminal knows by its long name.
 */
export function samePath(a: string, b: string): boolean {
  const canon = (p: string) => {
    let r = p;
    try {
      r = realpathSync.native(p);
    } catch {}
    r = r.replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return canon(a) === canon(b);
}

const heldFile = (ctx: Ctx) => join(homePaths(ctx.env).root, 'held.jsonl');

export function heldRuns(ctx: Ctx): HeldRun[] {
  try {
    const all = readFileSync(heldFile(ctx), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as HeldRun);
    const store = ctx.store();
    // Still waiting: the run ended held and was not resumed to completion since.
    return all.filter((h) => store.listRuns(200).find((r) => r.id === h.runId)?.status === 'held');
  } catch {
    return [];
  }
}

function log(ctx: Ctx, entry: Record<string, unknown>): void {
  const root = homePaths(ctx.env).root;
  mkdirSync(root, { recursive: true });
  appendFileSync(join(root, 'triggers.log'), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
}

/** Run every trigger in this repo that matches the event. Returns how many ran. */
export async function fire(
  ctx: Ctx,
  event: string,
  opts: { path?: string; root?: string } = {},
): Promise<number> {
  const root = opts.root ?? findRepoRoot(ctx.cwd);
  const matching = readTriggers(root).filter((t) => {
    if (t.event.startsWith('file:')) {
      if (!event.startsWith('file') || !opts.path) return false;
      const rel = relative(root, resolve(root, opts.path)).replace(/\\/g, '/');
      return compileGlob(t.event.slice(5)).regex.test(rel);
    }
    return t.event === event;
  });
  const quiet: Ctx = { ...ctx, cwd: root, out: () => {}, err: () => {} };
  for (const t of matching) {
    const runId = newId('run_');
    const code = await runCommand(quiet, t.script, t.args, {
      runId,
      noHeal: true,
      unattended: true,
    });
    const run = ctx
      .store()
      .listRuns(50)
      .find((r) => r.id === runId);
    const status = run?.status ?? (code === 0 ? 'ok' : 'failed');
    log(ctx, {
      event: t.event,
      trigger: t.id,
      script: t.script,
      runId,
      status,
      error: run?.error ?? null,
    });
    if (status === 'held') {
      const preview =
        (run?.error ?? '').replace(/^Needs confirmation:\s*/, '') || 'do something external';
      const h: HeldRun = { runId, script: t.script, event: t.event, root, preview, at: Date.now() };
      appendFileSync(heldFile(ctx), `${JSON.stringify(h)}\n`);
    }
    ctx.err(`${t.event} → ${t.script}: ${status}${status === 'held' ? ' (waiting for you)' : ''}`);
  }
  return matching.length;
}

/** `rfx trigger <event> [--path p]`: what the hooks and the watcher call. */
export async function triggerCommand(
  ctx: Ctx,
  event: string,
  opts: { path?: string },
): Promise<number> {
  await fire(ctx, event, opts);
  return 0;
}

/**
 * `rfx watch`: file and schedule triggers for this repo, until stopped (or `--for` seconds).
 * Ignores .git, node_modules and .reflex, debounces bursts, and ignores changes made while a
 * triggered script is running so a script cannot trigger itself in a loop.
 */
export async function watchCommand(ctx: Ctx, opts: { for?: string }): Promise<number> {
  const root = findRepoRoot(ctx.cwd);
  const tick = Number(ctx.env.REFLEX_WATCH_TICK_MS ?? 20_000);
  const until = opts.for ? Date.now() + Number(opts.for) * 1000 : Number.POSITIVE_INFINITY;
  let busy = false;
  let quietUntil = 0;
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  const firedMinute = new Map<string, string>();

  const flush = async () => {
    timer = null;
    if (busy) return;
    busy = true;
    const paths = [...pending];
    pending.clear();
    for (const p of paths) await fire(ctx, 'file', { path: p, root });
    quietUntil = Date.now() + 1000;
    busy = false;
  };
  const watcher = watch(root, { recursive: true }, (_type, name) => {
    if (!name) return;
    const rel = String(name).replace(/\\/g, '/');
    if (/^(\.git|node_modules|\.reflex)(\/|$)/.test(rel)) return;
    if (busy || Date.now() < quietUntil) return;
    pending.add(rel);
    if (!timer) timer = setTimeout(() => void flush(), 300);
  });
  const schedules = async () => {
    const now = new Date();
    const minute = now.toISOString().slice(0, 16);
    for (const t of readTriggers(root).filter((x) => x.event.startsWith('schedule:'))) {
      if (firedMinute.get(t.id) === minute || !cronMatches(t.event.slice(9), now)) continue;
      firedMinute.set(t.id, minute);
      busy = true;
      await fire(ctx, t.event, { root });
      quietUntil = Date.now() + 1000;
      busy = false;
    }
  };
  ctx.err(`Watching ${root} for file and schedule triggers. Ctrl+C to stop.`);
  await schedules();
  await new Promise<void>((done) => {
    const iv = setInterval(
      () => {
        if (Date.now() >= until) {
          clearInterval(iv);
          done();
          return;
        }
        void schedules();
      },
      Math.min(tick, Math.max(50, until - Date.now())),
    );
    if (Number.isFinite(until))
      setTimeout(() => {
        clearInterval(iv);
        done();
      }, until - Date.now());
  });
  watcher.close();
  if (timer) await flush();
  return 0;
}
