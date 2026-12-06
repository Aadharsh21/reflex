import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { execBashSync } from '../../packages/runtime/src/shell.ts';
import { parseAgentOutput } from '../harness/agent.ts';
import { createFixture, settle } from '../harness/repo.ts';
import { median, renderChart, renderMarkdown, summarize } from '../harness/report.ts';
import { readMeter, runEval, splitArgs } from '../harness/run.ts';
import type { Results } from '../harness/types.ts';
import { TASKS } from '../tasks/index.ts';
import type { Action } from '../tasks/types.ts';

const temps: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'reflex-eval-test-'));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** Carry out a task's demo steps directly (no hooks): what a careful Claude would do. */
function act(dir: string, actions: Action[]): void {
  for (const a of actions) {
    if ('bash' in a) {
      // Git Bash, found the way replay finds it: on Windows it is usually not on PATH.
      const r = execBashSync(a.bash, dir);
      if (r.exitCode !== 0 && !a.bash.includes('--test')) throw new Error(`${a.bash}: ${r.stderr}`);
    } else if ('write' in a) {
      mkdirSync(dirname(join(dir, a.write)), { recursive: true });
      writeFileSync(join(dir, a.write), a.content);
    } else if ('edit' in a) {
      const text = readFileSync(join(dir, a.edit), 'utf8');
      if (!text.includes(a.old)) throw new Error(`${a.edit}: "${a.old}" not found`);
      writeFileSync(join(dir, a.edit), text.replace(a.old, a.new));
    }
  }
}

describe('the task suite', () => {
  it('has 12 to 20 tasks with three variants each, one of them judgment work', () => {
    expect(TASKS.length).toBeGreaterThanOrEqual(12);
    expect(TASKS.length).toBeLessThanOrEqual(20);
    expect(new Set(TASKS.map((t) => t.name)).size).toBe(TASKS.length);
    expect(TASKS.filter((t) => t.kind === 'judgment').length).toBeGreaterThanOrEqual(1);
    for (const t of TASKS) expect(t.variants).toHaveLength(3);
  });

  // A check that passes before the work is done, or fails after it is done right, would make
  // every number in the report meaningless.
  it.each(TASKS.map((t) => [t.name, t] as const))(
    '%s: the check fails before the work and passes after it, for every variant',
    (_name, task) => {
      const dir = createFixture(temp(), task);
      for (const p of task.variants) {
        task.before?.(dir, p);
        settle(dir, 'test: prepare');
        expect(task.check(dir, p), `before ${JSON.stringify(p)}`).not.toBeNull();
        act(dir, task.demo(dir, p));
        expect(task.check(dir, p), `after ${JSON.stringify(p)}`).toBeNull();
        settle(dir, 'test: done');
      }
    },
  );
});

describe('reading claude -p output', () => {
  it('takes usage and cost from the result', () => {
    const out = parseAgentOutput(
      JSON.stringify({
        type: 'result',
        is_error: false,
        result: 'Done.',
        session_id: 'abc',
        num_turns: 4,
        duration_ms: 9000,
        total_cost_usd: 0.12,
        usage: {
          input_tokens: 10,
          output_tokens: 200,
          cache_read_input_tokens: 30000,
          cache_creation_input_tokens: 4000,
        },
      }),
      '',
      0,
    );
    expect(out).toMatchObject({
      tokens: { input: 10, output: 200, cacheRead: 30000, cacheWrite: 4000 },
      costUsd: 0.12,
      turns: 4,
      sessionId: 'abc',
      limit: false,
    });
    expect(out.error).toBeUndefined();
  });

  it('tells a usage limit from other failures', () => {
    const limited = parseAgentOutput(
      JSON.stringify({ type: 'result', is_error: true, result: 'Claude usage limit reached.' }),
      '',
      1,
    );
    expect(limited.limit).toBe(true);
    const other = parseAgentOutput('not json', 'Error: something broke', 1);
    expect(other.limit).toBe(false);
    expect(other.error).toBe('Error: something broke');
  });

  it('splits an offered command line', () => {
    expect(splitArgs(`rfx run x --name "a b" --v '1.0'`)).toEqual([
      'rfx',
      'run',
      'x',
      '--name',
      'a b',
      '--v',
      '1.0',
    ]);
  });

  it('sums metered calls from an offset', () => {
    const f = join(temp(), 'meter.jsonl');
    writeFileSync(
      f,
      [
        { usage: { input_tokens: 5, output_tokens: 1 }, costUsd: 0.1 },
        { usage: { input_tokens: 7, cache_read_input_tokens: 100 }, costUsd: 0.2 },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n'),
    );
    expect(readMeter(f, 1)).toMatchObject({
      calls: 1,
      tokens: { input: 7, cacheRead: 100 },
      costUsd: 0.2,
      lines: 2,
    });
  });
});

const tokens = (n: number) => ({ input: 0, output: 0, cacheRead: n, cacheWrite: 0 });
const results = (): Results => ({
  version: 1,
  mode: 'live',
  startedAt: '2026-12-03T00:00:00Z',
  updatedAt: '2026-12-03T00:00:00Z',
  complete: true,
  platform: 'win32',
  node: 'v24.0.0',
  claudeVersion: '2.1.335',
  model: 'default',
  baseline: 'median-of-recordings',
  tasks: [
    {
      name: 'a',
      summary: 'a',
      kind: 'mechanical',
      done: true,
      recordings: [
        { params: {}, tokens: tokens(40000), costUsd: 0.1, turns: 4, durationMs: 1, ok: true },
        { params: {}, tokens: tokens(60000), costUsd: 0.2, turns: 5, durationMs: 1, ok: true },
      ],
      compile: {
        path: 'accept',
        script: 'a',
        verified: '2/2',
        note: '',
        calls: 1,
        tokens: tokens(1500),
        costUsd: 0.001,
      },
      heldOut: {
        params: {},
        routed: 'a',
        confirmed: false,
        exitCode: 0,
        durationMs: 500,
        ok: true,
        calls: 0,
        tokens: tokens(0),
        costUsd: 0,
      },
    },
    {
      name: 'b',
      summary: 'b',
      kind: 'judgment',
      done: true,
      recordings: [
        { params: {}, tokens: tokens(80000), costUsd: 0.3, turns: 8, durationMs: 1, ok: true },
        { params: {}, tokens: tokens(80000), costUsd: 0.3, turns: 8, durationMs: 1, ok: false },
      ],
      compile: { path: 'none', note: 'mostly judgment', calls: 0, tokens: tokens(0), costUsd: 0 },
      heldOut: {
        params: {},
        routed: null,
        confirmed: false,
        exitCode: 1,
        durationMs: 10,
        ok: false,
        reason: 'rfx ran nothing',
        calls: 0,
        tokens: tokens(0),
        costUsd: 0,
      },
    },
  ],
});

describe('the report', () => {
  it('computes medians, savings and pay-back honestly', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    const s = summarize(results());
    expect(s.rows[0]).toMatchObject({ baselineTokens: 50000, reduction: 1, breakEven: 1 });
    expect(s.rows[1]).toMatchObject({ reduction: null, compiled: false });
    expect(s.medianReductionDone).toBe(1);
    // A task Reflex did not do counts as no saving in the whole-suite number.
    expect(s.medianReductionAll).toBe(0.5);
    expect(s.replayRate).toBe(1);
    expect(s.claudeOkRate).toBe(0.75);
    expect(s.reflexTotal).toBe(80000);
  });

  it('says where Reflex does not help, and marks stand-in numbers as not real', () => {
    const r = results();
    const md = renderMarkdown(r, summarize(r), 'benchmarks/tokens.svg');
    expect(md).toContain('## Where Reflex does not help');
    expect(md).toContain('`b`: not compiled: mostly judgment');
    expect(md).not.toContain('not real measurements');
    const fake = { ...r, mode: 'stand-in' as const };
    expect(renderMarkdown(fake, summarize(fake), 'x.svg')).toContain(
      'These are not real measurements',
    );
    const svg = renderChart(summarize(r));
    expect(svg).toContain('<title id="t">');
    expect(svg).toContain('0 tokens');
  });
});

describe('the harness end to end (offline stand-in for claude)', () => {
  it('records, compiles and replays, and resumes after a usage limit', async () => {
    const work = temp();
    const limit = join(work, 'limit-once');
    writeFileSync(limit, '');
    process.env.REFLEX_EVAL_LIMIT_ONCE = limit;
    const tasks = TASKS.filter((t) => ['release-version', 'fix-failing-test'].includes(t.name));
    const opts = {
      tasks,
      work,
      resultsFile: join(work, 'results.json'),
      standIn: true,
      fresh: false,
      budgetUsd: 1,
      log: () => {},
    };
    try {
      const first = await runEval(opts);
      expect(first.stopped).toMatch(/usage limit/);
      expect(first.results.complete).toBe(false);
      const second = await runEval(opts);
      expect(second.stopped).toBeUndefined();
      const r = second.results;
      expect(r.complete).toBe(true);
      expect(r.mode).toBe('stand-in');
      const [release, fix] = r.tasks;
      expect(release!.recordings).toHaveLength(2);
      expect(release!.recordings.every((x) => x.ok)).toBe(true);
      expect(release!.compile, JSON.stringify(release!.compile)).toMatchObject({
        path: 'accept',
        verified: '2/2',
      });
      expect(release!.heldOut).toMatchObject({
        ok: true,
        calls: 0,
        routed: release!.compile!.script,
      });
      // A different bug each time is judgment: Reflex refuses it instead of replaying a fix.
      expect(fix!.compile!.path).toBe('none');
      expect(fix!.heldOut!.ok).toBe(false);
      expect(JSON.parse(readFileSync(opts.resultsFile, 'utf8')).complete).toBe(true);
    } finally {
      delete process.env.REFLEX_EVAL_LIMIT_ONCE;
    }
  }, 120_000);
});
