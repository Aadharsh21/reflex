import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { readGitHead } from '../src/capture.ts';
import { readHead, refreshedWithin, refreshScripts, sessionContext } from '../src/context.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();

function repo() {
  const t = tempDir('reflex-ctx-');
  cleanups.push(t.cleanup);
  git(t.dir, 'init', '-q', '-b', 'main');
  git(
    t.dir,
    '-c',
    'user.name=A',
    '-c',
    'user.email=a@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'one',
  );
  return t.dir;
}

function save(
  dir: string,
  head: string,
  at = new Date().toISOString(),
  summary = 'Project snapshot from Reflex:\n- app: TypeScript 100%.',
) {
  mkdirSync(join(dir, '.reflex/out'), { recursive: true });
  writeFileSync(join(dir, '.reflex/out/context.json'), JSON.stringify({ head, at, summary }));
}

const env = {} as NodeJS.ProcessEnv;

describe('session context', () => {
  it('says nothing until a snapshot exists, on resume, or when turned off', () => {
    const dir = repo();
    expect(sessionContext({ cwd: dir, source: 'startup' }, { env })).toBeNull();
    save(dir, git(dir, 'rev-parse', 'HEAD'));
    expect(sessionContext({ cwd: dir, source: 'resume' }, { env })).toBeNull();
    expect(
      sessionContext({ cwd: dir, source: 'startup' }, { env: { REFLEX_CONTEXT: 'off' } }),
    ).toBeNull();
    writeFileSync(join(dir, '.reflex/out/context.json'), '{broken');
    expect(sessionContext({ cwd: dir, source: 'startup' }, { env })).toBeNull();
  });

  it('gives the saved summary with the live branch, from a subfolder too', () => {
    const dir = repo();
    save(dir, git(dir, 'rev-parse', 'HEAD'));
    mkdirSync(join(dir, 'src'));
    const c = sessionContext({ cwd: join(dir, 'src'), source: 'compact' }, { env })!;
    expect(c.stale).toBe(false);
    expect(c.text).toBe(
      `Project snapshot from Reflex:\n- app: TypeScript 100%.\n- Current branch: main at ${git(dir, 'rev-parse', '--short', 'HEAD')}.`,
    );
  });

  it('marks the snapshot stale when HEAD moved or it is a day old', () => {
    const dir = repo();
    const first = git(dir, 'rev-parse', 'HEAD');
    save(dir, first);
    git(
      dir,
      '-c',
      'user.name=A',
      '-c',
      'user.email=a@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'two',
    );
    const moved = sessionContext({ cwd: dir, source: 'startup' }, { env })!;
    expect(moved.stale).toBe(true);
    expect(moved.text).toContain('new commits since this snapshot');
    save(dir, git(dir, 'rev-parse', 'HEAD'), new Date(Date.now() - 25 * 3_600_000).toISOString());
    const old = sessionContext({ cwd: dir, source: 'startup' }, { env })!;
    expect(old.stale).toBe(true);
    expect(old.text).not.toContain('new commits');
  });

  it('clips a huge summary', () => {
    const dir = repo();
    save(dir, git(dir, 'rev-parse', 'HEAD'), undefined, 'x'.repeat(20_000));
    expect(sessionContext({ cwd: dir }, { env })!.text.length).toBe(3000);
  });

  it('reads HEAD from packed refs, a detached HEAD and a linked worktree', () => {
    const dir = repo();
    const sha = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'pack-refs', '--all');
    expect(readHead(dir)).toEqual({ sha, branch: 'main' });
    git(dir, 'checkout', '-q', '--detach');
    expect(readHead(dir)).toEqual({ sha, branch: null });
    git(dir, 'checkout', '-q', 'main');
    // Inside the repo's folder so the temp cleanup removes it too.
    git(dir, 'worktree', 'add', '-q', '-b', 'side', join(dir, 'wt'));
    expect(readHead(join(dir, 'wt'))).toEqual({ sha, branch: 'side' });
    const plain = tempDir('reflex-ctx-');
    cleanups.push(plain.cleanup);
    expect(readHead(plain.dir)).toEqual({ sha: null, branch: null });

    // What a recorded task starts from is always a commit, never a branch name.
    git(dir, 'pack-refs', '--all');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
    git(dir, 'pack-refs', '--all');
    mkdirSync(join(dir, 'wt', 'src'), { recursive: true });
    expect(readGitHead(join(dir, 'wt', 'src'))).toBe(sha);
    expect(readGitHead(dir)).toBe(git(dir, 'rev-parse', 'HEAD'));
    expect(readGitHead(dir)).not.toBe(sha);
  });

  it('refreshes at most once in a while, and the repo map only when there is one', () => {
    const dir = repo();
    expect(refreshedWithin(dir, 60_000)).toBe(false);
    mkdirSync(join(dir, '.reflex/out'), { recursive: true });
    writeFileSync(join(dir, '.reflex/out/context.refresh'), '');
    expect(refreshedWithin(dir, 60_000)).toBe(true);
    const past = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(dir, '.reflex/out/context.refresh'), past, past);
    expect(refreshedWithin(dir, 60_000)).toBe(false);
    expect(refreshScripts(dir)).toEqual(['context']);
    writeFileSync(join(dir, '.reflex/out/repo-map.md'), '# map\n');
    expect(refreshScripts(dir)).toEqual(['context', 'repo-map']);
  });
});
