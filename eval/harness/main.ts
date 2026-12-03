// `pnpm eval`: measure Claude Code from scratch against Reflex on the task suite.
//
//   pnpm eval                    print the plan and how many Claude Code runs it will make
//   pnpm eval --yes              run it (resumes where it stopped), then write the report
//   pnpm eval:report             rebuild docs/benchmarks.md from eval/results/latest.json
// Options: --fresh-baseline (one more live run per task), --model <name>, --budget <usd per run>,
// --only <task,task>, --work <folder>, --stand-in (offline stand-in for claude: tests only),
// --restart (forget the saved progress and start over).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS } from '../tasks/index.ts';
import { ROOT } from './agent.ts';
import { renderChart, renderMarkdown, summarize } from './report.ts';
import { runEval } from './run.ts';
import type { Results } from './types.ts';

interface Cli {
  command: 'run' | 'report';
  yes: boolean;
  standIn: boolean;
  fresh: boolean;
  restart: boolean;
  model?: string;
  budgetUsd: number;
  only?: string[];
  work: string;
  results: string;
  out: string;
}

export function parseCli(argv: string[]): Cli {
  const val = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const standIn = argv.includes('--stand-in');
  const work = val('--work') ?? join(tmpdir(), standIn ? 'reflex-eval-stand-in' : 'reflex-eval');
  const model = val('--model');
  const only = val('--only');
  return {
    command: argv[0] === 'report' ? 'report' : 'run',
    yes: argv.includes('--yes'),
    standIn,
    fresh: argv.includes('--fresh-baseline'),
    restart: argv.includes('--restart'),
    ...(model ? { model } : {}),
    budgetUsd: Number(val('--budget') ?? 1),
    ...(only ? { only: only.split(',') } : {}),
    work,
    results:
      val('--results') ?? join(ROOT, 'eval', 'results', standIn ? 'stand-in.json' : 'latest.json'),
    out: val('--out') ?? join(ROOT, 'docs', standIn ? 'benchmarks.stand-in.md' : 'benchmarks.md'),
  };
}

/** Offline numbers kept next to the eval's: hook latency now, healing from its last live run. */
function extras(): Results['extras'] {
  const ex: NonNullable<Results['extras']> = {};
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'bench-hooks.mjs')], {
    encoding: 'utf8',
  });
  try {
    const b = JSON.parse(r.stdout) as {
      budgetMs: number;
      routeBudgetMs: number;
      results: Record<string, { inProcessP95: number }>;
    };
    const entries = Object.entries(b.results);
    ex.hooks = {
      capturedP95Ms: Math.max(
        ...entries
          .filter(([k]) => !k.startsWith('user-prompt-submit'))
          .map(([, v]) => v.inProcessP95),
      ),
      routingP95Ms: Math.max(
        ...entries
          .filter(([k]) => k.startsWith('user-prompt-submit'))
          .map(([, v]) => v.inProcessP95),
      ),
      budgetMs: b.budgetMs,
      routeBudgetMs: b.routeBudgetMs,
    };
  } catch {}
  const heal = join(ROOT, 'eval', 'results', 'heal.json');
  if (existsSync(heal)) {
    const h = JSON.parse(readFileSync(heal, 'utf8')) as {
      date: string;
      platform: string;
      rows: { healed: boolean }[];
    };
    ex.healing = {
      healed: h.rows.filter((x) => x.healed).length,
      cases: h.rows.length,
      date: h.date,
      platform: h.platform,
    };
  }
  return ex;
}

export function writeReport(results: Results, out: string): void {
  const chart = join(
    dirname(out),
    'benchmarks',
    `${out.endsWith('.stand-in.md') ? 'tokens.stand-in' : 'tokens'}.svg`,
  );
  const s = summarize(results);
  mkdirSync(dirname(chart), { recursive: true });
  writeFileSync(chart, renderChart(s));
  writeFileSync(out, renderMarkdown(results, s, relative(dirname(out), chart).replace(/\\/g, '/')));
}

function plan(cli: Cli, tasks: typeof TASKS, done: Results | null): void {
  const left = tasks.filter((t) => !done?.tasks.find((d) => d.name === t.name && d.done));
  const runs = left.reduce((n, t) => {
    const recorded = done?.tasks.find((d) => d.name === t.name)?.recordings.length ?? 0;
    return n + (2 - recorded) + (cli.fresh ? 1 : 0);
  }, 0);
  const lines = [
    `Reflex eval: ${tasks.length} tasks${done ? ` (${tasks.length - left.length} already done, resuming)` : ''}.`,
    '',
    `Claude Code runs (claude -p, full agent sessions): ${runs}`,
    `  2 per task from scratch${cli.fresh ? ', plus 1 fresh baseline per task' : ''}; model: ${cli.model ?? 'your default'}; capped at $${cli.budgetUsd} each.`,
    `Small Reflex calls: up to ${left.length} naming calls while compiling, plus any AI holes in the held-out runs.`,
    `Estimate: about $${(runs * 0.05).toFixed(2)} to $${(runs * 0.2).toFixed(2)} API-equivalent. On a subscription it is not billed;`,
    '  it counts toward your usage limit. If a limit is hit, the eval stops cleanly and resumes next time.',
    '',
    `Work folder: ${cli.work}`,
    `Results: ${relative(ROOT, cli.results)}  Report: ${relative(ROOT, cli.out)}`,
    '',
    cli.standIn
      ? 'Stand-in mode: no real Claude calls.'
      : 'Nothing has run yet. Run `pnpm eval --yes` to start.',
  ];
  console.log(lines.join('\n'));
}

export async function main(argv: string[]): Promise<number> {
  const cli = parseCli(argv);
  if (cli.command === 'report') {
    if (!existsSync(cli.results)) {
      console.error(`No results at ${cli.results}. Run \`pnpm eval --yes\` first.`);
      return 1;
    }
    writeReport(JSON.parse(readFileSync(cli.results, 'utf8')) as Results, cli.out);
    console.log(`Wrote ${relative(ROOT, cli.out)}.`);
    return 0;
  }
  const tasks = cli.only ? TASKS.filter((t) => cli.only!.includes(t.name)) : TASKS;
  if (tasks.length === 0) {
    console.error(`No task matches --only. Tasks: ${TASKS.map((t) => t.name).join(', ')}`);
    return 1;
  }
  if (cli.restart) rmSync(cli.work, { recursive: true, force: true });
  const stateFile = join(cli.work, 'state.json');
  const saved = existsSync(stateFile)
    ? (JSON.parse(readFileSync(stateFile, 'utf8')) as Results)
    : null;
  if (!cli.yes && !cli.standIn) {
    plan(cli, tasks, saved);
    return 0;
  }
  if (!existsSync(join(ROOT, 'packages', 'plugin', 'dist', 'rfx.mjs'))) {
    console.error('Build first: pnpm build');
    return 1;
  }
  plan(cli, tasks, saved);
  console.log('');
  const outcome = await runEval({
    tasks,
    work: cli.work,
    resultsFile: cli.results,
    standIn: cli.standIn,
    fresh: cli.fresh,
    ...(cli.model ? { model: cli.model } : {}),
    budgetUsd: cli.budgetUsd,
    log: (l) => console.log(l),
  });
  if (outcome.results.complete) {
    outcome.results.extras = extras();
    writeFileSync(cli.results, `${JSON.stringify(outcome.results, null, 2)}\n`);
  }
  writeReport(outcome.results, cli.out);
  const s = summarize(outcome.results);
  console.log('');
  if (outcome.stopped)
    console.log(
      `Stopped: ${outcome.stopped}. Progress is saved; run the same command again later to resume.`,
    );
  console.log(
    `${s.tasks} tasks done. Held-out runs right: ${s.replayed}/${s.compiled} compiled. Median token reduction where Reflex did the task: ${s.medianReductionDone === null ? 'n/a' : `${(100 * s.medianReductionDone).toFixed(1)}%`}.`,
  );
  console.log(`Wrote ${relative(ROOT, cli.out)}.`);
  return outcome.stopped ? 2 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  process.exitCode = await main(process.argv.slice(2));
