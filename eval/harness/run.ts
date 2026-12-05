// The eval loop (F10.2). For each task, in its own fixture repo and one shared REFLEX_HOME:
//  1. two recordings: Claude Code does the task from scratch (`claude -p`, plugin loaded);
//  2. compile: `rfx suggest` + `rfx accept` when Reflex sees the repeat (nothing otherwise: a
//     script saved from one run only replays that run, ADR 0027);
//  3. held-out: the third variant typed as `rfx <prompt>`, as a developer would, then checked;
//  4. optionally (--fresh-baseline) Claude doing the held-out variant from scratch, in a copy.
// State is saved after every step, so a usage limit only pauses the eval.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { type ClaudeCommand, resolveClaude } from '../../packages/llm/src/claude.ts';
import type { Params, Task } from '../tasks/types.ts';
import { METER, RFX, runAgent, STAND_IN } from './agent.ts';
import { createFixture, git, settle } from './repo.ts';
import {
  type AgentRun,
  addTokens,
  type CompileResult,
  type HeldOutResult,
  type Metered,
  NO_TOKENS,
  type Results,
} from './types.ts';

export interface EvalOptions {
  tasks: Task[];
  /** Where fixture repos, REFLEX_HOME and the resumable state live (outside any repo). */
  work: string;
  /** Where the results are copied after every step (eval/results/latest.json). */
  resultsFile: string;
  standIn: boolean;
  fresh: boolean;
  model?: string;
  budgetUsd: number;
  log: (line: string) => void;
}

export interface EvalOutcome {
  results: Results;
  /** Why the eval stopped before the end, if it did. */
  stopped?: string;
}

const now = () => new Date().toISOString();

function claudeCommand(standIn: boolean): ClaudeCommand {
  if (standIn) return { command: process.execPath, args: [STAND_IN] };
  // REFLEX_CLAUDE_BIN, if the developer set one, is their real claude.
  return resolveClaude(process.env);
}

function claudeVersion(cmd: ClaudeCommand, standIn: boolean): string {
  if (standIn) return 'stand-in';
  const r = spawnSync(cmd.command, [...cmd.args, '--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return (r.stdout ?? '').trim() || 'unknown';
}

/** Splits an offered command line (`rfx run x --name "a b"`) into arguments. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

export function readMeter(file: string, from: number): Metered & { lines: number } {
  if (!existsSync(file)) return { calls: 0, tokens: NO_TOKENS, costUsd: 0, lines: 0 };
  const all = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  let tokens = NO_TOKENS;
  let costUsd = 0;
  for (const line of all.slice(from)) {
    const e = JSON.parse(line) as { usage?: Record<string, number> | null; costUsd?: number };
    const u = e.usage ?? {};
    tokens = addTokens(tokens, {
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
    });
    costUsd += e.costUsd ?? 0;
  }
  return { calls: all.length - from, tokens, costUsd, lines: all.length };
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    let r = p;
    try {
      r = realpathSync.native(p);
    } catch {}
    r = r.replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

function safeCheck(task: Task, dir: string, p: Params): string | null {
  try {
    return task.check(dir, p);
  } catch (err) {
    return `check failed: ${(err as Error).message.split('\n')[0]}`;
  }
}

export async function runEval(o: EvalOptions): Promise<EvalOutcome> {
  mkdirSync(o.work, { recursive: true });
  const stateFile = join(o.work, 'state.json');
  const home = join(o.work, 'home');
  const meterFile = join(o.work, 'meter.jsonl');
  const claude = claudeCommand(o.standIn);
  const results: Results = existsSync(stateFile)
    ? (JSON.parse(readFileSync(stateFile, 'utf8')) as Results)
    : {
        version: 1,
        mode: o.standIn ? 'stand-in' : 'live',
        startedAt: now(),
        updatedAt: now(),
        complete: false,
        platform: process.platform,
        node: process.version,
        claudeVersion: claudeVersion(claude, o.standIn),
        model: o.model ?? 'default',
        baseline: o.fresh ? 'fresh' : 'median-of-recordings',
        tasks: [],
      };
  if (results.mode !== (o.standIn ? 'stand-in' : 'live'))
    throw new Error(
      `${o.work} holds a ${results.mode} eval; use another --work folder or delete it to start over.`,
    );
  const save = () => {
    results.updatedAt = now();
    const text = `${JSON.stringify(results, null, 2)}\n`;
    writeFileSync(stateFile, text);
    mkdirSync(dirname(o.resultsFile), { recursive: true });
    writeFileSync(o.resultsFile, text);
  };

  const base: NodeJS.ProcessEnv = {
    ...process.env,
    REFLEX_HOME: home,
    NO_COLOR: '1',
    VISUAL: '',
    EDITOR: '',
    // The Stop hook's background refresh would race the harness's own `rfx suggest`.
    REFLEX_NO_BACKGROUND: '1',
    REFLEX_CLAUDE_BIN: METER,
    REFLEX_EVAL_REAL_CLAUDE: JSON.stringify(claude),
    REFLEX_EVAL_METER: meterFile,
  };
  for (const k of ['REFLEX_INTERNAL', 'REFLEX_NO_LLM', 'REFLEX_PASSTHROUGH', 'REFLEX_EVAL_PLAN'])
    delete base[k];
  // Recordings measure Claude alone: no built-in scripts to nudge it toward.
  const recordEnv = { ...base, REFLEX_NO_BUILTINS: '1', REFLEX_EVAL_PHASE: 'record' };

  const rfx = (dir: string, args: string[], phase: string) => {
    const r = spawnSync(process.execPath, [RFX, ...args], {
      cwd: dir,
      env: { ...base, REFLEX_NO_BUILTINS: '1', REFLEX_EVAL_PHASE: phase },
      encoding: 'utf8',
      timeout: 15 * 60_000,
      windowsHide: true,
    });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };

  const prepare = (task: Task, dir: string, p: Params) => {
    task.before?.(dir, p);
    settle(dir, 'eval: prepare the next variant');
  };

  /** A run cut off by a limit leaves a half-done task and a half-recorded session: undo both. */
  const undo = (dir: string, sessionId?: string) => {
    if (sessionId) rfx(dir, ['forget', sessionId], 'undo');
    git(dir, ['reset', '-q', '--hard']);
    git(dir, ['clean', '-q', '-fd']);
  };

  const agentRun = (
    task: Task,
    dir: string,
    p: Params,
    env: NodeJS.ProcessEnv,
    plugin = true,
  ): { run: AgentRun; limit: boolean; sessionId?: string } => {
    const out = runAgent({
      dir,
      prompt: task.prompt(p),
      env,
      claude,
      ...(o.model ? { model: o.model } : {}),
      budgetUsd: o.budgetUsd,
      plugin,
      ...(o.standIn ? { actions: task.demo(dir, p), planFile: join(o.work, 'plan.json') } : {}),
    });
    const reason = out.limit ? 'stopped by a usage limit' : safeCheck(task, dir, p);
    return {
      limit: out.limit,
      ...(out.sessionId ? { sessionId: out.sessionId } : {}),
      run: {
        params: p,
        tokens: out.tokens,
        costUsd: out.costUsd,
        turns: out.turns,
        durationMs: out.durationMs,
        ok: reason === null,
        ...(reason ? { reason } : {}),
        ...(out.error ? { error: out.error } : {}),
      },
    };
  };

  /**
   * Keep what Claude Code did (the session's journal, as the hooks wrote it) beside the results,
   * so `pnpm eval:fixtures` can turn a live run into offline test fixtures (ADR 0028).
   */
  const keepRecording = (task: string, n: number, dir: string, sessionId: string) => {
    const journal = join(home, 'journal', `${sessionId}.jsonl`);
    if (!existsSync(journal)) return;
    const out = join(dirname(o.resultsFile), 'recordings');
    mkdirSync(out, { recursive: true });
    copyFileSync(journal, join(out, `${task}-${n}.jsonl`));
    writeFileSync(
      join(out, `${task}-${n}.json`),
      `${JSON.stringify({ task, run: n, root: dir, sessionId }, null, 2)}\n`,
    );
  };

  const fmt = (r: AgentRun) =>
    `${r.ok ? 'ok' : `FAILED (${r.reason})`}, ${Object.values(r.tokens)
      .reduce((a, b) => a + b, 0)
      .toLocaleString('en-US')} tokens, $${r.costUsd.toFixed(3)}, ${r.turns} turns`;

  for (const [i, task] of o.tasks.entries()) {
    let tr = results.tasks.find((t) => t.name === task.name);
    if (!tr) {
      tr = { name: task.name, summary: task.summary, kind: task.kind, recordings: [], done: false };
      results.tasks.push(tr);
    }
    if (tr.done) continue;
    const tag = `[${i + 1}/${o.tasks.length}] ${task.name}`;
    const root = join(o.work, 'tasks', task.name);
    const dir = join(root, 'repo');
    if (!existsSync(dir)) createFixture(root, task);

    for (let n = tr.recordings.length; n < 2; n++) {
      const p = task.variants[n]!;
      prepare(task, dir, p);
      o.log(`${tag}: recording ${n + 1}/2 (Claude Code from scratch)`);
      const r = agentRun(task, dir, p, recordEnv);
      if (r.limit) {
        undo(dir, r.sessionId);
        save();
        return { results, stopped: `usage limit during ${task.name}, recording ${n + 1}` };
      }
      tr.recordings.push(r.run);
      o.log(`${tag}:   ${fmt(r.run)}`);
      if (!o.standIn && r.sessionId) keepRecording(task.name, n, dir, r.sessionId);
      settle(dir, `eval: after recording ${n + 1}`);
      save();
    }

    if (!tr.compile) {
      o.log(`${tag}: compiling the recorded runs`);
      const start = readMeter(meterFile, 0).lines;
      const listed = rfx(dir, ['--json', 'suggest'], 'compile');
      let list: { id: string; episodeIds: string[]; root?: string; status?: string }[] = [];
      try {
        list = JSON.parse(listed.out);
      } catch {}
      // Suggestions cover every repo in REFLEX_HOME; take the new one for this task's repo.
      const both = list.find(
        (s) => s.status === 'new' && s.episodeIds.length >= 2 && !!s.root && samePath(s.root, dir),
      );
      // No fallback to `rfx save` of the last run: that script is checked only against itself,
      // so it replays that run's values (the first live eval saved such scripts; ADR 0027).
      const r = both
        ? rfx(dir, ['accept', both.id], 'compile')
        : { out: 'Reflex did not offer these runs as one task.', err: '', code: 0 };
      const text = `${r.out}\n${r.err}`;
      const m = /Saved (\S+) \((?:project|global)\): verified (\d+\/\d+)/.exec(text);
      const metered = readMeter(meterFile, start);
      const compile: CompileResult = {
        path: m ? (both ? 'accept' : 'save') : 'none',
        ...(m ? { script: m[1]!, verified: m[2]! } : {}),
        note: m
          ? both
            ? 'Reflex saw the repeat and compiled both runs'
            : 'the two runs differed; compiled the last one alone'
          : `${both ? '' : `no repeat suggested for this repo (${list.length} suggestions in all); `}${(
              text
                .trim()
                .split('\n')
                .find((l) => l.trim()) ?? `rfx exited with ${r.code}`
            ).slice(0, 200)}`,
        calls: metered.calls,
        tokens: metered.tokens,
        costUsd: metered.costUsd,
      };
      tr.compile = compile;
      o.log(
        `${tag}:   ${compile.path === 'none' ? 'not compiled' : `${compile.script}, verified ${compile.verified}`}: ${compile.note}`,
      );
      settle(dir, 'eval: keep the saved script');
      save();
    }

    const p = task.variants[2];
    if (!tr.heldOut) {
      prepare(task, dir, p);
      if (o.fresh && !tr.fresh) {
        // Claude from scratch on the same starting point, in a copy without Reflex's script.
        const copy = join(root, 'fresh');
        rmSync(copy, { recursive: true, force: true });
        cpSync(dir, copy, { recursive: true });
        rmSync(join(copy, '.reflex'), { recursive: true, force: true });
        o.log(`${tag}: fresh baseline on the held-out variant`);
        const r = agentRun(
          task,
          copy,
          p,
          { ...recordEnv, REFLEX_HOME: join(o.work, 'fresh-home') },
          false,
        );
        if (r.limit) {
          save();
          return { results, stopped: `usage limit during ${task.name}, fresh baseline` };
        }
        tr.fresh = r.run;
        o.log(`${tag}:   ${fmt(r.run)}`);
        save();
      }
      o.log(`${tag}: held-out run through rfx`);
      const start = readMeter(meterFile, 0).lines;
      const t0 = Date.now();
      let r = rfx(dir, [task.prompt(p)], 'heldout');
      let routed = /→ rfx run (\S+)/.exec(r.err)?.[1] ?? null;
      let confirmed = false;
      const offered = /^\s*(rfx run \S+.*)$/m.exec(r.out)?.[1];
      if (!routed && r.code !== 0 && offered) {
        // The router asked first; a developer would say yes.
        const args = splitArgs(offered).slice(1);
        r = rfx(dir, args, 'heldout');
        routed = args[1] ?? null;
        confirmed = true;
      }
      // A step Reflex cannot vouch for (external or unknown) waits for a yes; give it one, as a
      // developer would (`rfx yes` in Claude Code), without repeating the finished steps.
      const waiting = /\(run (run_[A-Za-z0-9]+)\)/.exec(`${r.out}\n${r.err}`)?.[1];
      if (routed && r.code === 3 && waiting && /Needs confirmation/.test(`${r.out}\n${r.err}`)) {
        r = rfx(dir, ['resume', waiting, '--yes'], 'heldout');
        confirmed = true;
      }
      const reason = safeCheck(task, dir, p);
      const metered = readMeter(meterFile, start);
      const held: HeldOutResult = {
        params: p,
        routed,
        confirmed,
        exitCode: r.code,
        durationMs: Date.now() - t0,
        ok: reason === null && routed !== null,
        ...(routed === null
          ? { reason: `rfx ran nothing: ${(r.out.trim().split('\n')[0] ?? '').slice(0, 160)}` }
          : reason
            ? { reason }
            : {}),
        calls: metered.calls,
        tokens: metered.tokens,
        costUsd: metered.costUsd,
      };
      tr.heldOut = held;
      o.log(`${tag}:   ${held.ok ? 'ok' : `FAILED (${held.reason})`}, ${held.calls} model calls`);
      settle(dir, 'eval: after the held-out run');
      save();
    }
    tr.done = true;
    save();
  }
  results.complete = results.tasks.length === o.tasks.length && results.tasks.every((t) => t.done);
  save();
  return { results };
}
