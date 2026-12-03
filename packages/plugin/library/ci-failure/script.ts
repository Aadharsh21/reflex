import {
  cleanLines,
  countLine,
  extractFailures,
  formatFailures,
  reportFiles,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

interface Run {
  databaseId: number;
  status: string;
  conclusion: string;
  workflowName: string;
  headSha: string;
  url: string;
  displayTitle: string;
  createdAt: string;
}

interface Job {
  name: string;
  conclusion: string;
  steps: { name: string; conclusion: string }[];
}

export default defineReflex({
  name: 'ci-failure',
  description:
    'Find the latest failed GitHub Actions run for this branch and pull out just the errors from its logs',
  aliases: ['why-did-ci-fail', 'ci-logs', 'failed-ci', 'ci-errors'],
  examples: [
    'why did CI fail',
    'what failed in CI',
    'show me the CI errors',
    'check the failing GitHub Actions run',
    'why is the build red',
    'get the logs of the failed workflow',
    'get the errors from the last CI run',
    'what failed in github actions',
  ],
  params: z.object({
    run: z
      .string()
      .optional()
      .describe('A run id or URL (default: the latest failed run on this branch)'),
    branch: z.string().optional().describe('Branch to look at (default: the current one)'),
  }),
  effects: ['read', 'local-write'],
  requires: ['git', 'bin:gh'],
  output: z.object({ run: z.string().nullable(), failures: z.number() }),

  async run({ params, sh, fs, step, log, abort, env }) {
    const branch =
      params.branch ?? (await sh`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.trim();
    const head = (await sh`git rev-parse HEAD`.quiet()).stdout.trim();
    const picked = await step('find the failed run', async () => {
      const id = params.run ? /(\d{5,})/.exec(params.run)?.[1] : undefined;
      const fields = 'databaseId,status,conclusion,workflowName,headSha,url,displayTitle,createdAt';
      const list = await sh`gh run list --branch ${branch} --limit 30 --json ${fields}`
        .nothrow()
        .quiet();
      if (list.exitCode !== 0)
        return { error: list.stderr.trim() || list.stdout.trim(), run: null, latest: null };
      const runs = JSON.parse(list.stdout || '[]') as Run[];
      const latest = runs[0] ?? null;
      const failed = (r: Run) => ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion);
      const run = id
        ? (runs.find((r) => String(r.databaseId) === id) ??
          ({
            databaseId: Number(id),
            workflowName: 'run',
            url: params.run,
            headSha: '',
            conclusion: 'failure',
          } as Run))
        : (runs.find((r) => r.headSha === head && failed(r)) ?? runs.find(failed) ?? null);
      return { error: null, run, latest };
    });
    if (picked.error)
      abort(`gh could not list runs: ${picked.error.split('\n')[0]} (is \`gh auth login\` done?)`);
    if (!picked.run) {
      const l = picked.latest;
      log(
        l
          ? `No failed runs on ${branch}. Latest: ${l.workflowName} ${l.status === 'completed' ? l.conclusion : l.status} (${l.url}).`
          : `No workflow runs on ${branch}.`,
      );
      return { run: null, failures: 0 };
    }
    const run = picked.run;
    if (picked.latest && picked.latest.headSha === head && picked.latest.status !== 'completed')
      log(`Note: CI is still running for your latest commit (${picked.latest.url}).`);

    const detail = await step('read the failed jobs and logs', async () => {
      const jobs = await sh`gh run view ${String(run.databaseId)} --json jobs`.nothrow().quiet();
      const logs = await sh`gh run view ${String(run.databaseId)} --log-failed`.nothrow().quiet();
      return {
        jobs: jobs.exitCode === 0 ? ((JSON.parse(jobs.stdout) as { jobs: Job[] }).jobs ?? []) : [],
        log: logs.exitCode === 0 ? logs.stdout : '',
        logError: logs.exitCode === 0 ? null : logs.stderr.trim(),
      };
    });

    // --log-failed prints "job<TAB>step<TAB>2026-01-02T03:04:05.1234567Z message".
    const byStep = new Map<string, string[]>();
    for (const line of cleanLines(detail.log)) {
      const m = /^([^\t]+)\t([^\t]*)\t(?:﻿)?(?:\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?)?(.*)$/.exec(line);
      if (!m) continue;
      const key = `${m[1]} › ${m[2] || 'log'}`;
      const text = m[3]!.replace(/^##\[(?:group|endgroup)\].*$/, '');
      byStep.set(key, [...(byStep.get(key) ?? []), text]);
    }
    const failedSteps = detail.jobs.flatMap((j) =>
      j.steps.filter((s) => s.conclusion === 'failure').map((s) => `${j.name} › ${s.name}`),
    );

    const out: string[] = [
      `${run.workflowName} failed${run.headSha ? ` on ${run.headSha.slice(0, 7)}` : ''}: ${run.url}`,
    ];
    const report: string[] = [`# CI failure: ${run.workflowName}`, '', run.url, ''];
    let total = 0;
    for (const [key, lines] of byStep) {
      const text = lines.join('\n');
      const failures = extractFailures(text, { root: env.cwd });
      total += failures.length;
      out.push('', `${key}: ${countLine(failures)}`);
      out.push(
        ...formatFailures(failures, { perFile: 4, total: 12 })
          .split('\n')
          .map((l) => `  ${l}`),
      );
      report.push(
        `## ${key}`,
        '',
        '```',
        formatFailures(failures, { perFile: 30, total: 150 }),
        '```',
        '',
        '<details><summary>Last lines</summary>',
        '',
        '```',
        ...lines.filter((l) => l.trim()).slice(-60),
        '```',
        '',
        '</details>',
        '',
      );
    }
    if (byStep.size === 0) {
      out.push(
        '',
        failedSteps.length
          ? `Failed steps: ${failedSteps.join(', ')}`
          : 'GitHub returned no logs for the failed steps.',
      );
      if (detail.logError) out.push(`(${detail.logError.split('\n')[0]})`);
    }
    log(out.join('\n'));
    for (const f of reportFiles('ci-failure', report.join('\n'))) await fs.write(f.path, f.content);
    log('Full report: .reflex/out/ci-failure.md');
    return { run: String(run.databaseId), failures: total };
  },
});
