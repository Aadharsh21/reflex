import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runEval } from '../harness/run.ts';
import { TASKS } from '../tasks/index.ts';
import type { Action, Task } from '../tasks/types.ts';

/**
 * Each live eval (Windows, Claude Code 2.1.334) recorded every task twice. Real runs take
 * different steps each time, which the stand-in replaying a task's own `demo` never did, so the
 * offline eval passed while the first live one got 1 of 6 held-out runs right. This replays the
 * recorded runs of every fixture set, step for step (Grep, Glob and PowerShell included),
 * through the whole pipeline (hooks, suggest, accept, verify, held-out routing), so the offline
 * eval sees what Claude really does. Add a set with `pnpm eval:fixtures` after a live run.
 */
const FIXTURES = join(import.meta.dirname, '../../packages/compiler/test/fixtures');
/** Each live eval's recordings: `live-eval` (2026-12-03), `live-eval-2` (2026-12-04). */
const SETS = readdirSync(FIXTURES)
  .filter((d) => d.startsWith('live-eval'))
  .sort()
  .filter((d) => !process.env.REFLEX_REPLAY_SET || d === process.env.REFLEX_REPLAY_SET);
const hasPowerShell =
  process.platform === 'win32' ||
  spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' }).status === 0;

/** The parts of a stored episode (`@reflex/core/ir`) this replay reads. */
interface Episode {
  repo: { root: string };
  actions: {
    kind: string;
    tool?: string;
    args: Record<string, unknown>;
    result?: { output?: string };
  }[];
}

function recorded(set: string, task: string, i: number): Episode {
  return JSON.parse(readFileSync(join(FIXTURES, set, `${task}-${i}.json`), 'utf8')) as Episode;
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
  // `git log --format='%h|...'` lines: the hash first, the subject in any later field.
  for (const a of ep.actions)
    for (const line of String(a.result?.output ?? '').split(/\r?\n/)) {
      const [hash, ...fields] = line.split('|');
      if (!hash || !/^[0-9a-f]{7}$/.test(hash)) continue;
      const here = fields.map((f) => local.get(f)).find(Boolean);
      if (here && here !== hash) out.set(hash, here);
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
    else if (a.kind === 'search' && a.tool === 'Grep') out.push({ grep: args });
    else if (a.kind === 'search' && a.tool === 'Glob') out.push({ glob: args });
  }
  return out;
}

/** The task with its demo replaced by what Claude actually did in each recording. */
function asRecorded(set: string, task: Task): Task {
  const runs = [recorded(set, task.name, 0), recorded(set, task.name, 1)];
  return {
    ...task,
    check: (dir, p) => {
      const wrong = task.check(dir, p);
      if (wrong || task.name !== 'release-version' || p !== task.variants[2]) return wrong;
      // Both recorded runs signed their commit as Claude's; the script's own commit must not.
      const body = spawnSync('git', ['log', '-1', '--format=%B'], { cwd: dir, encoding: 'utf8' });
      return /co-authored-by/i.test(body.stdout) ? "the commit has Claude's co-author line" : null;
    },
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
const usesGnuOnly = (set: string, name: string) =>
  [0, 1].some((i) =>
    recorded(set, name, i).actions.some((a) =>
      /\bsed\s+(?:-E\s+)?-i\b|\bcat\s+-A\b/.test(String(a.args.command ?? '')),
    ),
  );

/**
 * A PowerShell step that names a file with a backslash (`docs\\install.md`) only works on
 * Windows: PowerShell on Linux and macOS treats the backslash as part of the file name. The
 * Windows CI job and the live eval still replay these.
 */
const usesWindowsPaths = (set: string, name: string) =>
  [0, 1].some((i) =>
    recorded(set, name, i).actions.some(
      (a) => a.args.shell === 'powershell' && /[\w.]\\[\w.]/.test(String(a.args.command ?? '')),
    ),
  );

const usesPowerShell = (set: string, name: string) =>
  [0, 1].some((i) => recorded(set, name, i).actions.some((a) => a.args.shell === 'powershell'));

/**
 * Mechanical tasks the recordings show Reflex cannot compile yet, and why (ADR 0027). They are
 * still replayed and reported; take one off when it compiles.
 */
const KNOWN_GAPS: Record<string, Record<string, string>> = {};

/**
 * Recordings the stand-in cannot redo offline, so nothing is asserted about them (they are still
 * replayed and reported). The live eval itself checks these tasks.
 */
const UNREPLAYABLE: Record<string, Record<string, string>> = {
  'live-eval-3': {
    'commit-report':
      'run 2 wrote its report with the Write tool, listing the commit the harness made after run 1; offline that commit gets another hash, so the replayed Write is wrong for the repo it lands in',
  },
};

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

describe.each(SETS)('the live eval recordings in %s, replayed offline', (set) => {
  const tasks = TASKS.filter(
    (t) =>
      (hasPowerShell || !usesPowerShell(set, t.name)) &&
      (process.platform === 'win32' || !usesWindowsPaths(set, t.name)) &&
      (process.platform !== 'darwin' || !usesGnuOnly(set, t.name)),
  ).map((t) => asRecorded(set, t));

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
      if (UNREPLAYABLE[set]?.[t.name]) continue;
      // The replayed steps must still do the task, or the fixture no longer matches the task.
      expect(
        t.recordings.every((r) => r.ok),
        text,
      ).toBe(true);
      if (t.kind === 'judgment' || KNOWN_GAPS[set]?.[t.name]) continue;
      expect(t.compile?.path, text).toBe('accept');
      expect(t.heldOut?.ok, text).toBe(true);
    }
  }, 900_000);
});
