import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runEval } from '../harness/run.ts';
import { TASKS } from '../tasks/index.ts';
import type { Action, Task } from '../tasks/types.ts';

/**
 * The first live eval (Windows, Claude Code 2.1.334) recorded each task twice; real runs took
 * different steps each time, which the stand-in replaying a task's own `demo` never did, so the
 * offline eval passed while the live one got 1 of 6 held-out runs right. This replays those 24
 * recorded runs, step for step, through the whole pipeline (hooks, suggest, accept, verify,
 * held-out routing), so the offline eval sees what Claude really does.
 */
const FIXTURES = join(import.meta.dirname, '../../packages/compiler/test/fixtures/live-eval');
const hasPowerShell =
  process.platform === 'win32' ||
  spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' }).status === 0;

/** The parts of a stored episode (`@reflex/core/ir`) this replay reads. */
interface Episode {
  repo: { root: string };
  actions: { kind: string; args: Record<string, unknown>; result?: { output?: string } }[];
}

function recorded(task: string, i: number): Episode {
  return JSON.parse(readFileSync(join(FIXTURES, `${task}-${i}.json`), 'utf8')) as Episode;
}

/** Every spelling of the folder the run was recorded in, longest first. */
function spellings(root: string): string[] {
  const fwd = root.replace(/\\/g, '/');
  const drive = /^([A-Za-z]):\//.exec(fwd);
  return [root, fwd, ...(drive ? [`/${drive[1]!.toLowerCase()}${fwd.slice(2)}`] : [])];
}

/**
 * Short hashes of commits the eval made between runs (`eval: after recording 1`) differ on
 * every machine. Map each recorded hash to the local commit with the same subject, so text the
 * run wrote from `git log` names the commits of this repo.
 */
function localHashes(ep: Episode, dir: string): Map<string, string> {
  const local = new Map<string, string>();
  const log = spawnSync('git', ['log', '--all', '--format=%h%x09%s'], {
    cwd: dir,
    encoding: 'utf8',
  });
  for (const line of (log.stdout ?? '').split('\n')) {
    const [hash, subject] = line.split('\t');
    if (hash && subject) local.set(subject, hash);
  }
  const out = new Map<string, string>();
  for (const a of ep.actions)
    for (const m of String(a.result?.output ?? '').matchAll(/\b([0-9a-f]{7})\|([^|\n]+)\|/g)) {
      const here = local.get(m[2]!);
      if (here && here !== m[1]) out.set(m[1]!, here);
    }
  return out;
}

/** The recorded steps as stand-in actions, with the recorded repo path moved to `dir`. */
function stepsOf(ep: Episode, dir: string): Action[] {
  const here = dir.replace(/\\/g, '/');
  const hashes = localHashes(ep, dir);
  const move = (text: string) =>
    [...hashes].reduce(
      (t, [from, to]) => t.split(from).join(to),
      spellings(ep.repo.root).reduce((t, s) => t.split(s).join(here), text),
    );
  const out: Action[] = [];
  for (const a of ep.actions) {
    const args = a.args;
    if (a.kind === 'shell') {
      const command = move(String(args.command));
      out.push(args.shell === 'powershell' ? { pwsh: command } : { bash: command });
    } else if (a.kind === 'read') out.push({ read: String(args.path) });
    else if (a.kind === 'write')
      out.push({ write: String(args.path), content: move(String(args.content)) });
    else if (a.kind === 'edit')
      for (const h of args.hunks as { old: string; new: string; replaceAll?: boolean }[])
        out.push({
          edit: String(args.path),
          old: move(h.old),
          new: move(h.new),
          all: h.replaceAll === true,
        });
    // Grep and Glob calls only inform Claude; scripts never replay them.
  }
  return out;
}

/** The task with its demo replaced by what Claude actually did in each recording. */
function asRecorded(task: Task): Task {
  const runs = [recorded(task.name, 0), recorded(task.name, 1)];
  return {
    ...task,
    demo: (dir, p) => {
      const i = task.variants.indexOf(p);
      if (i < 0 || i > 1) throw new Error(`${task.name}: no recording for ${JSON.stringify(p)}`);
      return stepsOf(runs[i]!, dir);
    },
  };
}

/**
 * The runs were recorded in Git Bash, whose tools are GNU's. macOS has BSD `sed` (`-i` needs a
 * suffix there) and `cat` (no `-A`), so those steps fail there for reasons outside Reflex.
 */
const usesGnuOnly = (name: string) =>
  [0, 1].some((i) =>
    recorded(name, i).actions.some((a) =>
      /\bsed\s+(?:-E\s+)?-i\b|\bcat\s+-A\b/.test(String(a.args.command ?? '')),
    ),
  );

const usesPowerShell = (name: string) =>
  [0, 1].some((i) => recorded(name, i).actions.some((a) => a.args.shell === 'powershell'));

/**
 * Mechanical tasks the recordings show Reflex cannot compile yet, and why (ADR 0027). They are
 * still replayed and reported; take one off when it compiles.
 */
const KNOWN_GAPS: Record<string, string> = {
  'release-version':
    "one run committed with a PowerShell here-string (`git commit -m @'...'@; if ($?) {...}`), " +
    'which the PowerShell parser does not read yet, so that step can be neither templated nor ' +
    'run in the sandbox; the other run checks a tag the first release never had',
};

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

describe('the live eval recordings, replayed offline', () => {
  const tasks = TASKS.filter(
    (t) =>
      (hasPowerShell || !usesPowerShell(t.name)) &&
      (process.platform !== 'darwin' || !usesGnuOnly(t.name)),
  ).map(asRecorded);

  it('compiles every mechanical task and gets its held-out run right', async () => {
    const work = mkdtempSync(join(tmpdir(), 'reflex-live-replay-'));
    if (!process.env.REFLEX_KEEP_REPLAY) temps.push(work);
    const { results } = await runEval({
      tasks,
      work,
      resultsFile: join(work, 'results.json'),
      standIn: true,
      fresh: false,
      budgetUsd: 1,
      log: () => {},
    });
    const report = results.tasks.map((t) => ({
      task: t.name,
      kind: t.kind,
      recorded: t.recordings.map((r) => r.ok),
      compile: t.compile?.path === 'none' ? t.compile.note : t.compile?.verified,
      heldOut: t.heldOut?.ok ? 'ok' : (t.heldOut?.reason ?? 'not run'),
    }));
    // Why a draft was not saved, from each verifier verdict the run left behind.
    const verdicts = readdirSync(join(work, 'home', 'drafts'), { withFileTypes: true })
      .filter(
        (d) => d.isDirectory() && existsSync(join(work, 'home', 'drafts', d.name, 'verdict.json')),
      )
      .map((d) => {
        const v = JSON.parse(
          readFileSync(join(work, 'home', 'drafts', d.name, 'verdict.json'), 'utf8'),
        ) as { verdict?: { status?: string; mismatches?: string[] } };
        return {
          draft: d.name,
          status: v.verdict?.status,
          why: v.verdict?.mismatches?.slice(0, 6),
        };
      })
      .filter((v) => v.status !== 'verified');
    const text = JSON.stringify({ report, verdicts }, null, 2);
    if (process.env.REFLEX_KEEP_REPLAY) console.log(work, text);
    for (const t of results.tasks) {
      // The replayed steps must still do the task, or the fixture no longer matches the task.
      expect(
        t.recordings.every((r) => r.ok),
        text,
      ).toBe(true);
      if (t.kind === 'judgment' || t.name in KNOWN_GAPS) continue;
      expect(t.compile?.path, text).toBe('accept');
      expect(t.heldOut?.ok, text).toBe(true);
    }
  }, 900_000);
});
