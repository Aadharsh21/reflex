import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineReflex } from '@reflex/runtime';
import { namesConfined, pathsOutside } from '@reflex/runtime/runner';
import { afterAll, describe, expect, it } from 'vitest';
import { fixtureRepo } from '../../runtime/test/fixture.ts';
import { verify } from '../src/verify.ts';

const repo = fixtureRepo();
afterAll(() => repo.cleanup());
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.dir, encoding: 'utf8' }).trim();

describe('verify never runs a command in the real repo', () => {
  it('stops a recorded `cd <repo> && ...` instead of running it there', async () => {
    // Regression: the first live eval's literal replays began with `cd "<repo>" &&`, so `git add -A
    // && git commit` ran in the developer's repo rather than the sandbox.
    const touch = defineReflex({
      name: 'touch',
      description: 'writes a file after changing into the recorded repo',
      effects: ['read', 'local-write'],
      run: async ({ sh }) => {
        await sh`cd ${repo.dir} && git commit --allow-empty -q -m touched && echo x > touched.txt`;
      },
    });
    const verdict = await verify({
      candidate: touch,
      reference: touch,
      params: {},
      cassette: { version: 1, sh: [], http: [], holes: [] },
      root: repo.dir,
      head,
    });
    expect(verdict.status).toBe('inconclusive');
    expect(verdict.mismatches.join('\n')).toMatch(/outside the sandbox/);
    expect(existsSync(join(repo.dir, 'touched.txt'))).toBe(false);
    const now = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.dir, encoding: 'utf8' });
    expect(now.trim()).toBe(head);
  });
});

describe('verify never writes outside the sandbox', () => {
  it('stops a writing command that names an absolute path outside it', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'reflex-outside-'));
    try {
      const target = join(elsewhere, 'copied.txt').replace(/\\/g, '/');
      const copy = defineReflex({
        name: 'copy-out',
        description: 'copies a file to a folder outside the repo',
        effects: ['read', 'local-write'],
        run: async ({ sh }) => {
          await sh`cp README.md ${target}`;
        },
      });
      const verdict = await verify({
        candidate: copy,
        reference: copy,
        params: {},
        cassette: { version: 1, sh: [], http: [], holes: [] },
        root: repo.dir,
        head,
      });
      expect(verdict.status).toBe('inconclusive');
      expect(verdict.mismatches.join('\n')).toMatch(/outside the sandbox/);
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe('pathsOutside', () => {
  const root = '/tmp/sandbox/repo';
  it('finds absolute paths, home and drive paths given as arguments', () => {
    expect(pathsOutside('cp notes.md ~/Desktop/', root)).toEqual(['~/Desktop/']);
    expect(pathsOutside('echo y > /etc/x', root)).toEqual(['/etc/x']);
    expect(pathsOutside('rm -rf /', root)).toEqual(['/']);
    expect(pathsOutside('echo a >> $HOME/.bashrc', root)).toEqual(['$HOME/.bashrc']);
    expect(pathsOutside('Set-Content C:\\Windows\\x y', root, 'powershell')).toEqual([
      'C:\\Windows\\x',
    ]);
    expect(
      pathsOutside(
        "foreach ($f in 'a') { [IO.File]::WriteAllText('C:\\Windows\\x', 'y') }",
        root,
        'powershell',
      ),
    ).toHaveLength(1);
  });
  it('ignores the sandbox, null devices, URLs and text that only mentions a path', () => {
    for (const ok of [
      'cp a /tmp/sandbox/repo/b',
      'npm test 2>/dev/null > out.txt',
      'curl -o x https://example.com/a/b',
      'git commit -m "fix: /api/users route"',
      "sed -i 's/acme-cli@1\\.4\\.0/acme-cli@1.5.0/g' README.md",
      'ls migrations/ && head -50 migrations/*',
    ])
      expect(pathsOutside(ok, root), ok).toEqual([]);
    expect(pathsOutside("git commit -q -m @'\nfix: /x\n'@", root, 'powershell')).toEqual([]);
  });
});

describe('namesConfined', () => {
  const win = 'C:\\Users\\dev\\Temp\\repo';
  it('finds the folder in any slash style or case', () => {
    expect(namesConfined('cd "C:\\Users\\dev\\Temp\\repo" && ls', [win])).toBe(true);
    expect(namesConfined('cd "C:/Users/dev/Temp/repo" && ls', [win])).toBe(true);
    expect(namesConfined('cd /c/users/dev/temp/repo; ls', [win])).toBe(true);
    expect(namesConfined('cat /home/me/repo/a.txt', ['/home/me/repo'])).toBe(true);
  });
  it('knows the macOS /private spelling of /var and /tmp, both ways', () => {
    // Regression: on macOS CI, `cd "/var/folders/..."` reached a repo recorded as
    // `/private/var/folders/...` and the guard did not see it.
    expect(namesConfined('cd "/var/folders/x/repo" && ls', ['/private/var/folders/x/repo'])).toBe(
      true,
    );
    expect(namesConfined('cd /private/tmp/repo; ls', ['/tmp/repo'])).toBe(true);
  });
  it('ignores other folders and longer names', () => {
    expect(namesConfined('ls src', [win])).toBe(false);
    expect(namesConfined('cat /home/me/repository/a.txt', ['/home/me/repo'])).toBe(false);
    expect(namesConfined('cd C:/Users/dev/Temp/repo2 && ls', [win])).toBe(false);
    expect(namesConfined('anything', undefined)).toBe(false);
  });
});
