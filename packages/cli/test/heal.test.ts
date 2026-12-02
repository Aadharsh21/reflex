import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';
import { describeWorld } from '../src/heal.ts';

describe('what a repair gets to see', () => {
  it('lists the folder of a missing path and what git says moved', () => {
    const repo = fixtureRepo();
    try {
      mkdirSync(join(repo.dir, 'src', 'components'), { recursive: true });
      writeFileSync(join(repo.dir, 'src', 'components', 'Button.tsx'), '');
      writeFileSync(join(repo.dir, 'NOTES.md'), '# notes');
      git(repo.dir, 'add', '-A');
      git(repo.dir, 'commit', '-qm', 'files');
      renameSync(join(repo.dir, 'NOTES.md'), join(repo.dir, 'CHANGES.md'));
      mkdirSync(join(repo.dir, 'app'));
      renameSync(join(repo.dir, 'src', 'components'), join(repo.dir, 'app', 'components'));

      const node = describeWorld(
        repo.dir,
        `ENOENT: no such file or directory, open '${join(repo.dir, 'NOTES.md')}'`,
      );
      expect(node).toMatch(/Missing: NOTES\.md\nFiles in \.\/:[\s\S]*CHANGES\.md/);
      expect(node).toContain('git status --short:');
      expect(node).toMatch(/ D NOTES\.md/);
      expect(node).toContain('Recent commits:');

      const bash = describeWorld(
        repo.dir,
        "ls: cannot access 'src/components': No such file or directory",
      );
      expect(bash).toMatch(/Missing: src[\\/]components\nFiles in src\/:/);
      expect(bash).toContain('app/');
    } finally {
      repo.cleanup();
    }
  });

  it('stays inside the repository', () => {
    const repo = fixtureRepo();
    try {
      expect(
        describeWorld(repo.dir, "ENOENT: no such file or directory, open '/etc/nope/x'"),
      ).not.toContain('Missing:');
    } finally {
      repo.cleanup();
    }
  });
});
