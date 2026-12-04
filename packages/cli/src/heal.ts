import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homePaths } from '@reflex/core/home';
import type { Episode } from '@reflex/core/ir';
import { checkPatch, classifyFailure, proposePatch, type ScriptShape } from '@reflex/healer';
import { claudeCli, type LlmBackend } from '@reflex/llm';
import type { DefinedReflex } from '@reflex/runtime';
import type { RunResult } from '@reflex/runtime/runner';
import { paramCards, writeCard } from './cards.ts';
import type { Ctx } from './env.ts';
import { c, clip } from './format.ts';
import { isUserEntry, type ScriptEntry } from './library.ts';
import { loadScript } from './loader.ts';
import { type Case, verifyAndPromote } from './promote.ts';

/**
 * Healing (F7.3): when a live run fails, decide why. Transient failures are retried,
 * preconditions are explained, and drift or logic failures get one capped repair from Claude.
 * A repair is kept only if it passes static checks, reproduces every recorded run in the
 * sandbox, and then finishes the failed run (resumed, so finished steps are not repeated).
 * Otherwise the previous version is restored and the user is told to ask Claude directly.
 */

export interface HealInput {
  entry: ScriptEntry;
  def: DefinedReflex;
  result: RunResult;
  /** Where the run happened (the repository root). */
  cwd: string;
  /** Resume the failed run with the current script; returns the exit code. */
  resume: (force: boolean) => Promise<number>;
  llm?: LlmBackend;
  sleep?: (ms: number) => Promise<void>;
}

export function shapeOf(def: DefinedReflex): ScriptShape {
  return {
    name: def.name,
    params: paramCards(def.params).map((p) => p.name),
    effects: [...(def.effects ?? ['read', 'local-write'])],
  };
}

/** The script's regression suite: recorded runs whose episode is still known to this machine. */
export function readCases(ctx: Ctx, entry: ScriptEntry): Case[] {
  const dir = join(entry.dir, 'tests');
  if (!existsSync(dir)) return [];
  const store = ctx.store();
  const out: Case[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    try {
      const t = JSON.parse(readFileSync(join(dir, f), 'utf8')) as {
        episode: string;
        params?: Record<string, unknown>;
        cassette: Case['cassette'];
        reference: string;
        compare?: unknown;
      };
      const episode: Episode | null = store.episode(t.episode);
      if (!episode || typeof t.reference !== 'string') continue;
      out.push({
        episode,
        params: t.params ?? {},
        cassette: t.cassette,
        literalSource: t.reference,
        ...(t.compare === 'outcome' ? { compare: 'outcome' as const } : {}),
      });
    } catch {}
  }
  return out;
}

const versionNumbers = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .map((f) => /^v(\d+)\.ts$/.exec(f)?.[1])
        .filter((n): n is string => n !== undefined)
        .map(Number)
        .sort((a, b) => a - b)
    : [];

/** Keep the current script as the next `versions/vN.ts`, then write the new source. */
export function replaceWithVersion(entry: ScriptEntry, source: string): void {
  const versions = join(entry.dir, 'versions');
  mkdirSync(versions, { recursive: true });
  const next = (versionNumbers(versions).at(-1) ?? 0) + 1;
  copyFileSync(entry.file, join(versions, `v${next}.ts`));
  writeFileSync(entry.file, source);
}

/**
 * Put the newest kept version back. The replaced script is kept as `versions/rolled-back-*.ts`
 * so nothing is lost. Returns the version restored, or null if there was none.
 */
export function rollback(entry: ScriptEntry): string | null {
  const versions = join(entry.dir, 'versions');
  const last = versionNumbers(versions).at(-1);
  if (last === undefined) return null;
  const file = join(versions, `v${last}.ts`);
  copyFileSync(entry.file, join(versions, `rolled-back-${Date.now()}.ts`));
  copyFileSync(file, entry.file);
  rmSync(file);
  return `v${last}`;
}

const run = (cwd: string, args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  return r.status === 0 ? r.stdout.trimEnd() : '';
};

function listing(dir: string, limit = 60): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
      .slice(0, limit)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch {
    return [];
  }
}

/**
 * What the model needs to see to repair drift: the error only says what is missing, not
 * what replaced it. Lists the nearest existing folder of each missing path, the repo root,
 * and what git says changed (renames show up here). Capped so the prompt stays small.
 */
export function describeWorld(cwd: string, error: string): string {
  const parts: string[] = [];
  const missing = new Set<string>();
  for (const m of error.matchAll(
    /(?:open|access|stat|scandir|lstat|cannot access|cannot open)\s+['"`]([^'"`]+)['"`]/gi,
  ))
    missing.add(m[1]!);
  for (const m of error.matchAll(/(?:^|\s)([\w./\\-]+): No such file or directory/g))
    missing.add(m[1]!);
  for (const p of [...missing].slice(0, 3)) {
    let dir = isAbsolute(p) ? dirname(p) : dirname(resolve(cwd, p));
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    const rel = relative(cwd, dir) || '.';
    // Outside the repo, or on another drive (Windows gives an absolute path then): skip.
    if (rel.startsWith('..') || isAbsolute(rel)) continue;
    parts.push(
      `Missing: ${relative(cwd, resolve(cwd, p))}\nFiles in ${rel}/:\n${listing(dir).join('\n')}`,
    );
  }
  parts.push(`Files in the repo root:\n${listing(cwd, 80).join('\n')}`);
  const status = run(cwd, ['status', '--short']).split('\n').slice(0, 40).join('\n');
  if (status) parts.push(`git status --short:\n${status}`);
  const log = run(cwd, ['log', '-n', '8', '--name-status', '--format=%h %s'])
    .split('\n')
    .slice(0, 60)
    .join('\n');
  if (log) parts.push(`Recent commits:\n${log}`);
  return parts.join('\n\n');
}

function failedStep(result: RunResult): string | null {
  return [...result.steps].reverse().find((s) => s.status === 'error')?.name ?? null;
}

function recentOps(result: RunResult): string {
  return result.ops
    .slice(-8)
    .map((o) => `${o.kind} ${o.detail}${o.exitCode !== undefined ? ` (exit ${o.exitCode})` : ''}`)
    .join('\n');
}

export async function healFailedRun(ctx: Ctx, h: HealInput): Promise<number | null> {
  const error = h.result.error ?? '';
  const why = classifyFailure(error);
  const sleep = h.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  if (why.kind === 'precondition') {
    ctx.err(c.yellow(`Reflex did not change the script: ${why.hint}`));
    return null;
  }
  if (why.kind === 'transient') {
    for (const wait of [2_000, 8_000]) {
      ctx.err(c.dim(`That looks temporary; trying again in ${wait / 1000}s.`));
      await sleep(wait);
      const code = await h.resume(false);
      if (code === 0) return 0;
    }
    return null;
  }
  if (ctx.env.REFLEX_NO_LLM === '1' || ctx.env.REFLEX_NO_HEAL === '1') return null;
  if (!isUserEntry(h.entry)) {
    ctx.err(
      c.yellow(
        `${h.def.name} is a built-in script, so Reflex does not repair it on its own. \`rfx eject ${h.def.name}\` makes it yours to change.`,
      ),
    );
    return null;
  }
  const entry = h.entry;

  const name = h.def.name;
  const before = readFileSync(h.entry.file, 'utf8');
  ctx.err(c.dim(`Asking Claude for a small repair of ${name} (${why.kind})…`));
  let proposal: Awaited<ReturnType<typeof proposePatch>>;
  try {
    proposal = await proposePatch(h.llm ?? claudeCli, {
      script: name,
      source: before,
      step: failedStep(h.result),
      error: clip(error, 4000),
      recent: recentOps(h.result),
      world: describeWorld(h.cwd, error),
    });
  } catch (err) {
    ctx.err(c.yellow(`No repair: ${(err as Error).message}`));
    return fallback(ctx, h);
  }
  const cost = `$${proposal.usage.costUsd.toFixed(4)}`;
  if (proposal.source.trim() === before.trim()) {
    ctx.err(
      c.yellow(`Claude found no change to make (${proposal.explanation || 'no reason given'}).`),
    );
    return fallback(ctx, h);
  }

  // Load the candidate from a draft, never from the script folder, until it has passed.
  const drafts = join(homePaths(ctx.env).root, 'drafts', `${name}-repair`);
  rmSync(drafts, { recursive: true, force: true });
  mkdirSync(drafts, { recursive: true });
  writeFileSync(join(drafts, '..', 'package.json'), '{ "private": true, "type": "module" }\n');
  const draftFile = join(drafts, 'script.ts');
  writeFileSync(draftFile, proposal.source);
  let candidate: DefinedReflex;
  try {
    candidate = await loadScript(draftFile);
  } catch (err) {
    ctx.err(
      c.yellow(`The repair does not load (${(err as Error).message}); kept the script as it was.`),
    );
    return fallback(ctx, h);
  }
  const problems = checkPatch(
    { source: before, shape: shapeOf(h.def) },
    { source: proposal.source, shape: shapeOf(candidate) },
  );
  if (problems.length) {
    ctx.err(c.yellow(`Rejected the repair: ${problems.join('; ')}.`));
    return fallback(ctx, h);
  }

  const cases = readCases(ctx, h.entry);
  if (cases.length > 0) {
    const r = await verifyAndPromote(ctx, {
      name,
      scope: entry.scope,
      source: proposal.source,
      cases,
      replace: h.entry,
    });
    if (r.status !== 'verified') {
      ctx.err(
        c.yellow(
          `Rejected the repair: it no longer reproduces the recorded runs (${r.verdict.summary}).`,
        ),
      );
      return fallback(ctx, h);
    }
  } else {
    replaceWithVersion(h.entry, proposal.source);
  }
  rmSync(drafts, { recursive: true, force: true });
  await writeCard(h.entry);

  ctx.err(c.dim('Finishing the failed run with the repaired script…'));
  const code = await h.resume(true);
  if (code !== 0) {
    rollback(h.entry);
    await writeCard(h.entry);
    ctx.err(c.yellow('The repair did not finish the run, so the previous version is back.'));
    return fallback(ctx, h);
  }
  const checked = cases.length
    ? `verified against ${cases.length} recorded run${cases.length === 1 ? '' : 's'}`
    : 'no recorded runs to check against';
  ctx.err(
    `${c.green('✓')} Repaired ${c.bold(name)}: ${proposal.explanation} ${c.dim(`(${checked}, ${cost})`)}`,
  );
  ctx.err(c.dim(`The old version is kept; \`rfx rollback ${name}\` puts it back.`));
  return 0;
}

function fallback(ctx: Ctx, h: HealInput): null {
  ctx.err(
    `Ask Claude to do it this time: "${h.def.description}". Reflex will learn the new way when you \`rfx save\` it.`,
  );
  return null;
}

/** `rfx rollback <name>` */
export async function rollbackCommand(ctx: Ctx, entry: ScriptEntry): Promise<number> {
  const restored = rollback(entry);
  if (!restored) {
    ctx.err(`${entry.name} has no earlier version.`);
    return 1;
  }
  await writeCard(entry);
  ctx.out(
    ctx.json
      ? JSON.stringify({ name: entry.name, restored })
      : `Restored ${entry.name} ${restored}.`,
  );
  return 0;
}
