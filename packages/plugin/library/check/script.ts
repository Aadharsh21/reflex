import {
  cleanLines,
  commandsFor,
  countLine,
  detectProject,
  extractFailures,
  type Failure,
  formatFailures,
  looksMissing,
  type ProjectCommand,
  reportFiles,
  type Task,
  tail,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const KINDS: Record<string, Task[]> = {
  all: ['format-check', 'lint', 'typecheck', 'test'],
  format: ['format-check'],
  lint: ['lint'],
  types: ['typecheck'],
  tests: ['test'],
  build: ['build'],
};

interface Outcome {
  label: string;
  task: Task;
  status: 'passed' | 'failed' | 'missing';
  failures: Failure[];
  /** Last lines of output, for failures no parser understood. */
  tail: string[];
  seconds: number;
}

export default defineReflex({
  name: 'check',
  description:
    'Run the project checks (format, lint, type check, tests) with its own tools and show only what failed',
  aliases: ['checks', 'precheck', 'verify-project'],
  examples: [
    { prompt: 'run the tests', params: { only: 'tests' } },
    { prompt: 'make sure the tests pass', params: { only: 'tests' } },
    { prompt: 'are the tests passing', params: { only: 'tests' } },
    { prompt: 'run the tests and tell me what failed', params: { only: 'tests' } },
    'run the test suite',
    { prompt: 'run lint', params: { only: 'lint' } },
    { prompt: 'run the linter', params: { only: 'lint' } },
    { prompt: 'typecheck the project', params: { only: 'types' } },
    { prompt: 'does the build pass', params: { only: 'build' } },
    'run all the checks',
    'check everything before I push',
    'run lint and the tests',
  ],
  params: z.object({
    only: z
      .enum(['all', 'format', 'lint', 'types', 'tests', 'build'])
      .default('all')
      .describe('Run one kind of check instead of all of them'),
    build: z.boolean().default(false).describe('Also run the build'),
    stopEarly: z.boolean().default(false).describe('Stop at the first check that fails'),
  }),
  effects: ['read', 'local-write'],
  requires: [
    'file:package.json|file:pyproject.toml|file:setup.py|file:requirements.txt|file:Cargo.toml|file:go.mod|file:pom.xml|file:build.gradle|file:build.gradle.kts|file:Gemfile|file:composer.json|file:deno.json|file:*.sln|file:*.csproj|file:Makefile|file:justfile',
  ],
  output: z.object({ ok: z.boolean(), failed: z.array(z.string()), summary: z.string() }),

  async run({ params, sh, fs, step, log, abort, env }) {
    const info = await step('find the project tools', () => detectProject(fs, env.os));
    const tasks = [
      ...KINDS[params.only]!,
      ...(params.build && params.only === 'all' ? (['build'] as Task[]) : []),
    ];
    const plan = tasks.flatMap((t) => commandsFor(info, t));
    if (plan.length === 0) {
      abort(
        `No ${params.only === 'all' ? 'checks' : `${params.only} check`} found: no package scripts, configured linters or test runners for ${info.ecosystems.join(', ') || 'this folder'}.`,
      );
    }

    // Quiet, non-interactive output: no colors, no watch mode, no progress bars.
    const quiet = sh.with({ env: { CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', TERM: 'dumb' } });
    const outcomes: Outcome[] = [];
    for (const cmd of plan) {
      const o = await step(cmd.label, async (): Promise<Outcome> => {
        const t0 = Date.now();
        const r = await quiet.raw(cmd.command).nothrow().quiet();
        const output = `${r.stdout}\n${r.stderr}`;
        const seconds = (Date.now() - t0) / 1000;
        if (looksMissing(output, r.exitCode))
          return {
            label: cmd.label,
            task: cmd.task,
            status: 'missing',
            failures: [],
            tail: tail(output, 2),
            seconds,
          };
        const failed = cmd.failWhenOutput
          ? listedProblems(cmd, r.stdout).length > 0
          : r.exitCode !== 0;
        if (!failed)
          return {
            label: cmd.label,
            task: cmd.task,
            status: 'passed',
            failures: [],
            tail: [],
            seconds,
          };
        const failures = cmd.failWhenOutput
          ? listedProblems(cmd, r.stdout).map((file) => ({
              kind: 'error' as const,
              source: cmd.label,
              file,
              message: 'not formatted',
              detail: [],
            }))
          : extractFailures(output, { root: env.cwd });
        return {
          label: cmd.label,
          task: cmd.task,
          status: 'failed',
          failures,
          tail: tail(output, 12),
          seconds,
        };
      });
      outcomes.push(o);
      if (o.status === 'failed' && params.stopEarly) break;
    }

    const lines: string[] = [];
    for (const o of outcomes) {
      const time = `${o.seconds.toFixed(1)}s`;
      if (o.status === 'passed') lines.push(`✓ ${o.label}  ${time}`);
      else if (o.status === 'missing') lines.push(`- ${o.label}: not installed, skipped`);
      else {
        lines.push(
          `✗ ${o.label}: ${o.failures.length ? countLine(o.failures) : 'failed'}  ${time}`,
        );
        const body = o.failures.length
          ? formatFailures(o.failures, { perFile: 4, total: 15 })
          : o.tail.join('\n');
        lines.push(...body.split('\n').map((l) => `    ${l}`));
        if (o.task === 'format-check') lines.push('    `rfx format` fixes formatting.');
      }
    }
    log(lines.join('\n'));

    const failed = outcomes.filter((o) => o.status === 'failed');
    const summary = failed.length
      ? `${failed.length} of ${outcomes.length} checks failed: ${failed.map((o) => o.label).join(', ')}`
      : `All ${outcomes.filter((o) => o.status === 'passed').length} checks passed`;
    if (failed.length) {
      // A report Claude can read in one go instead of re-running everything.
      const report = [
        `# Check failures`,
        '',
        ...failed.flatMap((o) => [
          `## ${o.label} (\`${plan.find((p) => p.label === o.label)?.command}\`)`,
          '',
          '```',
          o.failures.length
            ? formatFailures(o.failures, { perFile: 20, total: 200, warnings: false })
            : cleanLines(o.tail.join('\n')).join('\n'),
          '```',
          '',
        ]),
      ].join('\n');
      for (const f of reportFiles('check', report)) await fs.write(f.path, f.content);
      abort(`${summary}. Details: .reflex/out/check.md`);
    }
    log(summary);
    return { ok: true, failed: [], summary };
  },
});

/** Files a "list problems" tool printed, minus ignored folders (gofmt -l lists vendor/ too). */
function listedProblems(cmd: ProjectCommand, stdout: string): string[] {
  const ignore = cmd.failWhenOutput?.ignore ? new RegExp(cmd.failWhenOutput.ignore) : null;
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !ignore?.test(l));
}
