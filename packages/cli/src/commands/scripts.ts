import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { describeRequirement, unmetRequirements } from '@reflex/core/builtins';
import { newId, sha256 } from '@reflex/core/hash';
import { homePaths } from '@reflex/core/home';
import { findRepoRoot } from '@reflex/core/paths';
import { claudeCli, createHoleBackend } from '@reflex/llm';
import type { DefinedReflex, RunMode, z } from '@reflex/runtime';
import {
  type HoleHandler,
  parseRunJournal,
  type RunEvent,
  type RunResult,
  runScript,
} from '@reflex/runtime/runner';
import { makeCall } from '../chain.ts';
import type { Ctx } from '../env.ts';
import { c, clip, table } from '../format.ts';
import { healFailedRun } from '../heal.ts';
import {
  createScript,
  findScript,
  isValidName,
  listScripts,
  removeScript,
  type Scope,
  type ScriptEntry,
} from '../library.ts';
import { loadScript } from '../loader.ts';
import { printNext } from '../next.ts';

/** `--bump minor --dry --name=x` style leftovers become a params object. */
export function parseParamArgs(args: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const kv = /^([A-Za-z_][\w-]*)=(.*)$/s.exec(a);
    if (kv) {
      out[kv[1]!] = kv[2]!;
      continue;
    }
    const flag = /^--?([A-Za-z_][\w-]*)(?:=(.*))?$/s.exec(a);
    if (!flag) continue;
    const key = flag[1]!;
    if (flag[2] !== undefined) out[key] = flag[2];
    else if (args[i + 1] !== undefined && !args[i + 1]!.startsWith('-')) out[key] = args[++i]!;
    else out[key] = true;
  }
  return out;
}

function camel(k: string): string {
  return k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

/** Coerce CLI strings to the types the script's zod object schema expects. */
export function coerceParams(
  schema: z.ZodType | undefined,
  raw: Record<string, string | boolean>,
): Record<string, unknown> {
  const shape = (schema as { shape?: Record<string, z.ZodType> } | undefined)?.shape ?? {};
  const out: Record<string, unknown> = {};
  for (const [k0, v] of Object.entries(raw)) {
    const k = k0 in shape ? k0 : camel(k0);
    let t = shape[k] as { def?: { type?: string; innerType?: unknown } } | undefined;
    while (t?.def && ['default', 'optional', 'nullable', 'prefault'].includes(t.def.type ?? '')) {
      t = t.def.innerType as typeof t;
    }
    const type = t?.def?.type;
    if (type === 'number' && typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)))
      out[k] = Number(v);
    else if (type === 'boolean' && typeof v === 'string')
      out[k] = v === 'true' || v === '1' || v === 'yes';
    else if (type === 'array' && typeof v === 'string') out[k] = v.split(',').map((s) => s.trim());
    else out[k] = v;
  }
  return out;
}

async function askTty(preview: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const a = await rl.question(`${c.yellow('external')} ${preview}\nRun? (y/N) `);
    return /^y(es)?$/i.test(a.trim());
  } finally {
    rl.close();
  }
}

/** AI holes answered by `claude -p` on the user's subscription, cached and budgeted. */
export function holeBackend(ctx: Ctx, script: string, hash: string): HoleHandler {
  const perRun = Number(ctx.env.REFLEX_HOLE_BUDGET_USD ?? 0.5);
  return createHoleBackend({
    llm: claudeCli,
    cacheDir: join(homePaths(ctx.env).root, 'cache', 'holes'),
    scope: `${script}@${hash}`,
    ...(ctx.env.REFLEX_NO_LEARN === '1'
      ? {}
      : { learnFile: join(homePaths(ctx.env).root, 'learned.json') }),
    perRunUsd: Number.isFinite(perRun) && perRun > 0 ? perRun : 0.5,
  });
}

function printer(ctx: Ctx, verbose: boolean): (e: RunEvent) => void {
  return (e) => {
    if (ctx.json) return;
    switch (e.t) {
      case 'step':
        ctx.err(
          `${e.status === 'ok' ? c.green('✓') : c.red('✗')} ${e.name} ${c.dim(e.replayed ? '(done earlier, skipped)' : `${Math.round(e.durationMs)} ms`)}`,
        );
        break;
      case 'op':
        if (e.kind === 'hole' && e.outcome === 'ran') {
          // AI holes always show what they cost: the point of Reflex is knowing.
          const u = e.usage;
          const cost = e.learned
            ? 'learned, no tokens'
            : e.cached
              ? 'cached, no tokens'
              : u
                ? `${u.inputTokens + u.outputTokens} tokens, $${u.costUsd.toFixed(4)}`
                : '';
          ctx.err(`  ${c.magenta('ai')} ${clip(e.detail, 80)} ${c.dim(cost)}`);
          break;
        }
        if (e.quiet && !verbose) break;
        if (e.outcome !== 'ran' || verbose) {
          const tag =
            e.outcome === 'stubbed'
              ? c.yellow('would')
              : e.outcome === 'replayed'
                ? c.cyan('replay')
                : c.dim('ran');
          ctx.err(`  ${tag} ${clip(e.detail, 100)} ${c.dim(e.effect)}`);
        }
        break;
      case 'log':
        ctx.err(
          e.message
            .split('\n')
            .map((l) => `  ${l}`)
            .join('\n'),
        );
        break;
      default:
        break;
    }
  };
}

const EXIT: Record<RunResult['status'], number> = { ok: 0, failed: 1, aborted: 2, held: 3 };

export interface RunFlags {
  runId?: string;
  /** Do not try to repair a failed run (set for runs started by healing itself). */
  noHeal?: boolean;
  /** Started by a trigger: nobody is there to confirm anything, even with a terminal. */
  unattended?: boolean;
  dryRun?: boolean;
  record?: boolean;
  yes?: boolean;
  verbose?: boolean;
  param?: string[];
}

async function execute(
  ctx: Ctx,
  entry: ScriptEntry,
  def: DefinedReflex,
  params: Record<string, unknown>,
  flags: RunFlags,
  resumeFrom?: RunEvent[],
  cwdOverride?: string,
): Promise<number> {
  const mode: RunMode = flags.dryRun ? 'dry-run' : flags.record ? 'record' : 'live';
  const runId = flags.runId ?? newId('run_');
  const journal = join(homePaths(ctx.env).runs, `${runId}.jsonl`);
  const cwd = cwdOverride ?? findRepoRoot(ctx.cwd);
  const unmet = unmetRequirements(def.requires, ctx.cwd, ctx.env);
  if (unmet.length) {
    ctx.err(
      `${def.name} needs ${unmet.map(describeRequirement).join(' and ')}, which ${unmet.length === 1 ? 'is' : 'are'} not here.`,
    );
    return 2;
  }
  const store = ctx.store();
  const startedAt = Date.now();
  store.recordRun({
    id: runId,
    script: def.name,
    scope: entry.scope,
    mode,
    status: 'running',
    startedAt,
    endedAt: null,
    params,
    journal,
    error: null,
  });
  const interactive = process.stdin.isTTY === true && !ctx.json && !flags.unattended;
  const sourceHash = sha256(readFileSync(entry.file));
  const result = await runScript(def, {
    cwd,
    invokedFrom: cwdOverride ? cwd : ctx.cwd,
    mode,
    params,
    runId,
    journalFile: journal,
    sourceHash,
    allowExternal: flags.yes === true,
    ...(interactive ? { confirm: askTty } : {}),
    ...(resumeFrom ? { resumeFrom } : {}),
    onEvent: printer(ctx, flags.verbose === true),
    ...(ctx.env.REFLEX_NO_LLM === '1' ? {} : { holes: holeBackend(ctx, def.name, sourceHash) }),
    call: makeCall(ctx, {
      cwd,
      mode,
      allowExternal: flags.yes === true,
      ...(interactive ? { confirm: askTty } : {}),
      holes: (script, file) =>
        ctx.env.REFLEX_NO_LLM === '1'
          ? undefined
          : holeBackend(ctx, script, sha256(readFileSync(file))),
      print: printer(ctx, flags.verbose === true),
      depth: 1,
    }),
  });
  store.recordRun({
    id: runId,
    script: def.name,
    scope: entry.scope,
    mode,
    status: result.status,
    startedAt,
    endedAt: Date.now(),
    params,
    journal,
    error: result.error ?? null,
  });
  if (ctx.json) {
    ctx.out(JSON.stringify({ ...result, journal }, null, 2));
  } else {
    const secs = (result.durationMs / 1000).toFixed(1);
    const label = {
      ok: c.green('done'),
      failed: c.red('failed'),
      aborted: c.yellow('aborted'),
      held: c.yellow('held'),
    }[result.status];
    ctx.err(`${label} ${c.bold(def.name)} in ${secs}s ${c.dim(`(run ${runId})`)}`);
    if (result.error)
      ctx.err(
        result.status === 'held'
          ? `${result.error}\nRe-run with --yes to allow it, or run in a terminal to confirm.`
          : result.error,
      );
  }
  if (result.status === 'failed' && mode === 'live' && !flags.noHeal) {
    const healed = await healFailedRun(ctx, {
      cwd,
      entry,
      def,
      result,
      resume: async () => {
        // Re-read the script: a repair may have replaced it.
        const current = await loadScript(entry.file);
        const events = parseRunJournal(readFileSync(journal, 'utf8'));
        return execute(
          ctx,
          entry,
          current,
          params,
          { ...flags, noHeal: true, runId: newId('run_') },
          events,
          cwd,
        );
      },
    });
    if (healed !== null) return healed;
  }
  if (result.status === 'failed' && !ctx.json)
    ctx.err(c.dim(`Resume after fixing: rfx resume ${runId}`));
  if (result.status === 'ok' && mode === 'live' && !ctx.json && !flags.unattended)
    printNext(ctx, def.name, runId);
  return EXIT[result.status];
}

export async function runCommand(
  ctx: Ctx,
  name: string,
  extra: string[],
  flags: RunFlags,
): Promise<number> {
  const entry = findScript(name, ctx.cwd, ctx.env);
  if (!entry) {
    ctx.err(
      `No script named "${name}". \`rfx list\` shows what exists, \`rfx new ${name}\` creates it.`,
    );
    return 1;
  }
  const def = await loadScript(entry.file);
  const raw = { ...parseParamArgs(flags.param ?? []), ...parseParamArgs(extra) };
  return execute(ctx, entry, def, coerceParams(def.params, raw), flags);
}

function findRunJournal(ctx: Ctx, id: string): string | null {
  const dir = homePaths(ctx.env).runs;
  if (!existsSync(dir)) return null;
  const matches = readdirSync(dir).filter((f) => f.endsWith('.jsonl') && f.startsWith(id));
  return matches.length === 1 ? join(dir, matches[0]!) : null;
}

export async function resumeRun(
  ctx: Ctx,
  id: string,
  flags: RunFlags & { force?: boolean },
): Promise<number> {
  const file = findRunJournal(ctx, id);
  if (!file) {
    ctx.err(`No run matches "${id}". \`rfx runs\` lists recent runs.`);
    return 1;
  }
  const events = parseRunJournal(readFileSync(file, 'utf8'));
  const start = events.find((e): e is Extract<RunEvent, { t: 'start' }> => e.t === 'start');
  const end = events.find((e) => e.t === 'end');
  if (!start) {
    ctx.err('That run journal has no start event.');
    return 1;
  }
  if (end && end.t === 'end' && end.status === 'ok') {
    ctx.err('That run already finished successfully; nothing to resume.');
    return 0;
  }
  const entry =
    findScript(start.script, start.cwd, ctx.env) ?? findScript(start.script, ctx.cwd, ctx.env);
  if (!entry) {
    ctx.err(`Script "${start.script}" no longer exists.`);
    return 1;
  }
  const hash = sha256(readFileSync(entry.file));
  if (start.sourceHash && start.sourceHash !== hash && !flags.force) {
    ctx.err(
      'The script changed since that run. Completed steps may not line up; pass --force to resume anyway.',
    );
    return 1;
  }
  const def = await loadScript(entry.file);
  const params = (start.params ?? {}) as Record<string, unknown>;
  return execute(
    ctx,
    entry,
    def,
    params,
    { ...flags, dryRun: start.mode === 'dry-run', record: start.mode === 'record' },
    events,
    start.cwd,
  );
}

export function newCommand(
  ctx: Ctx,
  name: string,
  opts: { global?: boolean; description?: string },
): number {
  if (!isValidName(name)) {
    ctx.err('Script names use lowercase letters, digits and dashes, like `weekly-report`.');
    return 1;
  }
  const scope: Scope = opts.global ? 'global' : 'project';
  try {
    const e = createScript(
      name,
      scope,
      opts.description ?? `TODO: describe ${name}`,
      ctx.cwd,
      ctx.env,
    );
    ctx.out(
      ctx.json ? JSON.stringify(e) : `Created ${e.file}\nRun it with: rfx run ${name} --dry-run`,
    );
    return 0;
  } catch (err) {
    ctx.err((err as Error).message);
    return 1;
  }
}

export function listCommand(ctx: Ctx): number {
  const all = listScripts(ctx.cwd, ctx.env);
  if (ctx.json) {
    ctx.out(JSON.stringify(all, null, 2));
    return 0;
  }
  const scripts = all.filter((s) => s.scope !== 'builtin');
  const builtins = all.filter((s) => s.scope === 'builtin');
  if (scripts.length === 0)
    ctx.out(
      'No scripts of your own yet. Do a task twice in Claude Code and Reflex offers it as one, or `/reflex:save` the task you just did.',
    );
  else
    ctx.out(
      table([
        [c.dim('NAME'), c.dim('SCOPE'), c.dim('DESCRIPTION')],
        ...scripts.map((s) => [c.bold(s.name), s.scope, clip(s.description, 70)]),
      ]),
    );
  if (builtins.length)
    ctx.out(
      c.dim(
        `Built in (${builtins.length}): ${builtins.map((b) => b.name).join(', ')}. \`rfx builtins\` for details.`,
      ),
    );
  return 0;
}

export function editCommand(ctx: Ctx, name: string): number {
  const entry = findScript(name, ctx.cwd, ctx.env);
  if (!entry) {
    ctx.err(`No script named "${name}".`);
    return 1;
  }
  const editor = ctx.env.VISUAL || ctx.env.EDITOR;
  if (!editor || ctx.json) {
    ctx.out(entry.file);
    return 0;
  }
  const r = spawnSync(`${editor} "${entry.file}"`, { stdio: 'inherit', shell: true });
  return r.status ?? 0;
}

export async function rmCommand(ctx: Ctx, name: string, opts: { yes?: boolean }): Promise<number> {
  const entry = findScript(name, ctx.cwd, ctx.env);
  if (!entry) {
    ctx.err(`No script named "${name}".`);
    return 1;
  }
  if (entry.scope === 'builtin') {
    ctx.err(
      `${name} is built in and cannot be deleted. \`rfx builtins off ${name}\` turns it off.`,
    );
    return 1;
  }
  if (!opts.yes) {
    if (!process.stdin.isTTY) {
      ctx.err(`This deletes ${entry.dir} for good. Re-run with --yes to confirm.`);
      return 1;
    }
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const a = await rl.question(
      `Delete ${entry.scope} script ${name} (${entry.dir})? This cannot be undone. (y/N) `,
    );
    rl.close();
    if (!/^y(es)?$/i.test(a.trim())) return 2;
  }
  removeScript(entry);
  ctx.out(ctx.json ? JSON.stringify({ removed: name }) : `Removed ${name}.`);
  return 0;
}

export function runsCommand(ctx: Ctx, opts: { limit?: number }): number {
  const runs = ctx.store().listRuns(opts.limit ?? 20);
  if (ctx.json) {
    ctx.out(JSON.stringify(runs, null, 2));
    return 0;
  }
  if (runs.length === 0) {
    ctx.out('No runs yet.');
    return 0;
  }
  ctx.out(
    table([
      [c.dim('RUN'), c.dim('SCRIPT'), c.dim('MODE'), c.dim('STATUS'), c.dim('TIME')],
      ...runs.map((r) => [
        r.id,
        r.script,
        r.mode,
        r.status,
        r.endedAt ? `${((r.endedAt - r.startedAt) / 1000).toFixed(1)}s` : '-',
      ]),
    ]),
  );
  return 0;
}
