// Fixture repositories for eval tasks: a git repo with the task's files and history, and a
// local bare remote as `origin`, so a stray push can never reach a real server.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Commit, Task } from '../tasks/types.ts';

const IDENTITY = { name: 'Eval Dev', email: 'dev@example.invalid' };
/** The first commit is dated before every date the tasks ask about. */
const START_DATE = '2026-10-01T12:00:00Z';

export function git(dir: string, args: string[], env: Record<string, string> = {}): string {
  const r = spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function commit(dir: string, c: Commit): void {
  writeFiles(dir, c.files);
  const author = c.author ?? IDENTITY.name;
  git(dir, ['add', '-A']);
  // Commits between runs get the real time: `git log --since` stops walking at the first commit
  // older than its date, so a backdated commit on top would hide everything under it.
  git(dir, ['commit', '-q', '--allow-empty', '-m', c.message], {
    GIT_AUTHOR_NAME: author,
    GIT_AUTHOR_EMAIL: IDENTITY.email,
    GIT_COMMITTER_NAME: author,
    GIT_COMMITTER_EMAIL: IDENTITY.email,
    ...(c.date ? { GIT_AUTHOR_DATE: c.date, GIT_COMMITTER_DATE: c.date } : {}),
  });
  if (c.tag) git(dir, ['tag', c.tag]);
}

/** Builds `<root>/repo` (the task's repository) and `<root>/remote.git`. */
export function createFixture(root: string, task: Task): string {
  const dir = join(root, 'repo');
  const remote = join(root, 'remote.git');
  mkdirSync(dir, { recursive: true });
  git(root, ['init', '-q', '--bare', remote]);
  git(dir, ['init', '-q', '-b', 'main']);
  // Local settings only: the developer's global git config stays out of the fixture's history.
  git(dir, ['config', 'user.name', IDENTITY.name]);
  git(dir, ['config', 'user.email', IDENTITY.email]);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'tag.gpgsign', 'false']);
  commit(dir, { message: 'chore: initial commit', files: task.files, date: START_DATE });
  for (const c of task.history ?? []) commit(dir, c);
  git(dir, ['remote', 'add', 'origin', remote]);
  git(dir, ['push', '-q', 'origin', 'main', '--tags']);
  return dir;
}

/** What a developer does between tasks: commit whatever the last run left behind. */
export function settle(dir: string, message: string): void {
  if (git(dir, ['status', '--porcelain']) === '') return;
  commit(dir, { message, files: {} });
}
