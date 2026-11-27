import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();

/** A small repo with one tag, one commit after it, and a local bare remote named origin. */
export function fixtureRepo(): { dir: string; remote: string; cleanup: () => void } {
  const t = tempDir('reflex-fixture-');
  const dir = join(t.dir, 'repo');
  const remote = join(t.dir, 'remote.git');
  mkdirSync(dir);
  git(t.dir, 'init', '--bare', '-q', remote);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'config', 'tag.gpgsign', 'false');
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true }, null, 2)}\n`,
  );
  writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'chore: init');
  git(dir, 'tag', 'v1.0.0');
  writeFileSync(join(dir, 'index.js'), 'export const x = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'feat: add x');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', '-u', 'origin', 'main', '--tags');
  return { dir, remote, cleanup: t.cleanup };
}
