import { spawnSync } from 'node:child_process';
import { builtinEnabled, builtinSettings, unmetRequirements } from '@reflex/core/builtins';
import { findRepoRoot } from '@reflex/core/paths';
import { runScript } from '@reflex/runtime/runner';
import type { Ctx } from './env.ts';
import { c, clip } from './format.ts';
import { listBuiltins, type ScriptEntry } from './library.ts';
import { loadScript } from './loader.ts';

const MAX_LINES = 14;

/** Built-ins worth trying first, most useful first; none pushes or calls a model on its own. */
const FIRST: [name: string, what: string][] = [
  ['check', "run this project's lint, types and tests"],
  ['affected-tests', 'run only the tests your changes touch'],
  ['repo-map', 'map the most important files in this repository'],
  ['organize', 'sort a messy folder (shows the plan first)'],
  ['csv-profile', 'profile a CSV file'],
];

function hasCommits(root: string, days: number): boolean {
  const git = (...args: string[]) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  const me = git('config', 'user.email').stdout?.trim();
  if (!me) return false;
  const log = git(
    'log',
    '--all',
    '--no-merges',
    '-1',
    `--since=${days}.days`,
    `--author=${me}`,
    '--format=%h',
  );
  return log.status === 0 && log.stdout.trim() !== '';
}

/** The standup text for this repository. A dry run: git is read, no file is written. */
async function standup(
  ctx: Ctx,
  entry: ScriptEntry,
): Promise<{ period: string; text: string } | null> {
  const root = findRepoRoot(ctx.cwd);
  const period = hasCommits(root, 6) ? 'week' : hasCommits(root, 29) ? 'month' : null;
  if (!period) return null;
  try {
    const lines: string[] = [];
    const r = await runScript(await loadScript(entry.file), {
      cwd: root,
      mode: 'dry-run',
      params: { period },
      onEvent: (e) => {
        if (e.t === 'log') lines.push(e.message);
      },
    });
    return r.status === 'ok' && lines.length ? { period, text: lines.join('\n') } : null;
  } catch {
    return null;
  }
}

/**
 * The history held nothing to save, so show what Reflex can do here anyway: the user's recent
 * work from the built-in `standup`, or, with no commits to report, built-ins that fit this folder.
 */
export async function showSomethingUseful(ctx: Ctx): Promise<void> {
  const settings = builtinSettings(ctx.env);
  const on = listBuiltins(ctx.env).filter((b) => builtinEnabled(b.name, settings));
  const entry = on.find((b) => b.name === 'standup');
  const report = entry ? await standup(ctx, entry) : null;
  const ideas: string[] = [];
  for (const [name, what] of FIRST) {
    const b = on.find((x) => x.name === name);
    if (!b || ideas.length === 3) continue;
    const def = await loadScript(b.file).catch(() => null);
    if (def && unmetRequirements(def.requires, ctx.cwd, ctx.env).length === 0)
      ideas.push(`  rfx ${name.padEnd(15)} ${what}`);
  }
  if (report) {
    const lines = report.text.split('\n');
    ctx.out('');
    ctx.out('Meanwhile, here is one of the built-in scripts on this repository:');
    ctx.out('');
    for (const l of lines.slice(0, MAX_LINES)) ctx.out(l ? `  ${clip(l, 160)}` : '');
    ctx.out('');
    ctx.out(
      c.dim(
        `That was \`rfx standup --period ${report.period}\`${lines.length > MAX_LINES ? ` (first ${MAX_LINES} of ${lines.length} lines)` : ''}.`,
      ),
    );
  }
  if (ideas.length) {
    ctx.out('');
    ctx.out(`${report ? 'Also ready now' : 'These built-in scripts work here right away'}:`);
    for (const i of ideas) ctx.out(i);
  }
}
