import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import type { DefinedReflex } from '@reflex/runtime';
import {
  type HoleHandler,
  type RunOptions,
  type RunResult,
  runScript,
} from '@reflex/runtime/runner';

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();

/** Write files (paths relative to `dir`, parent folders created). */
export function files(dir: string, map: Record<string, string>): void {
  for (const [p, content] of Object.entries(map)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), content);
  }
}

export interface Repo {
  dir: string;
  remote: string;
  git: (...args: string[]) => string;
  commit: (message: string, map?: Record<string, string>) => string;
  cleanup: () => void;
}

/** A git repository with a local bare remote, identity set, and an initial commit. */
export function repo(initial: Record<string, string> = { 'README.md': '# fixture\n' }): Repo {
  const t = tempDir('reflex-lib-');
  const dir = join(t.dir, 'repo');
  const remote = join(t.dir, 'remote.git');
  mkdirSync(dir);
  git(t.dir, 'init', '--bare', '-q', '-b', 'main', remote);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [
    ['user.name', 'Fixture'],
    ['user.email', 'fixture@example.com'],
    ['commit.gpgsign', 'false'],
    ['tag.gpgsign', 'false'],
    ['core.autocrlf', 'false'],
  ])
    git(dir, 'config', k!, v!);
  git(dir, 'remote', 'add', 'origin', remote);
  const r: Repo = {
    dir,
    remote,
    git: (...args) => git(dir, ...args),
    commit: (message, map = {}) => {
      files(dir, map);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '--allow-empty', '-m', message);
      return git(dir, 'rev-parse', 'HEAD');
    },
    cleanup: t.cleanup,
  };
  r.commit('chore: init', initial);
  return r;
}

/** A folder that is not a repository. */
export function folder(map: Record<string, string> = {}): { dir: string; cleanup: () => void } {
  const t = tempDir('reflex-lib-');
  files(t.dir, map);
  return t;
}

export interface Ran extends RunResult {
  logs: string;
}

/** Run a library script the way `rfx run` does (live mode unless told otherwise). */
export async function run(
  def: DefinedReflex,
  cwd: string,
  params: Record<string, unknown> = {},
  opts: Partial<RunOptions> & { holes?: HoleHandler } = {},
): Promise<Ran> {
  const logs: string[] = [];
  const r = await runScript(def, {
    cwd,
    params,
    mode: 'live',
    onEvent: (e) => {
      if (e.t === 'log') logs.push(e.message);
    },
    ...opts,
  });
  return { ...r, logs: logs.join('\n') };
}
