import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { defineReflex } from '@reflex/runtime';
import { describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';
import { createSandbox, diffDigests, treeDigest } from '../src/sandbox.ts';
import { compareTraces, effectTrace, extendsTrace, refsCreatedBy, verify } from '../src/verify.ts';

describe('sandbox', () => {
  it('clones at the start commit with its own refs and disabled remotes', () => {
    const r = fixtureRepo();
    try {
      const head = git(r.dir, 'rev-parse', 'HEAD~1');
      git(r.dir, 'tag', 'made-later');
      mkdirSync(join(r.dir, 'node_modules', 'dep'), { recursive: true });
      const s = createSandbox(r.dir, head, { tags: ['made-later'], branches: [] });
      try {
        expect(s.kind).toBe('clone');
        expect(git(s.dir, 'rev-parse', 'HEAD')).toBe(head);
        expect(existsSync(join(s.dir, 'index.js'))).toBe(false);
        expect(git(s.dir, 'tag')).not.toContain('made-later');
        expect(git(s.dir, 'remote', 'get-url', 'origin')).toMatch(/reflex-sandbox-disabled/);
        expect(existsSync(join(s.dir, 'node_modules', 'dep'))).toBe(true);
        git(s.dir, 'tag', 'sandbox-only');
        expect(git(r.dir, 'tag')).not.toContain('sandbox-only');
      } finally {
        s.cleanup();
      }
      expect(existsSync(s.dir)).toBe(false);
    } finally {
      r.cleanup();
    }
  });

  it('drops tags a later run made on later commits, and keeps older ones', () => {
    // Regression: the live eval's release task read `git tag` and saw the next run's release.
    const r = fixtureRepo();
    try {
      const start = git(r.dir, 'rev-parse', 'HEAD~1');
      git(r.dir, 'tag', 'before-run', start);
      git(r.dir, 'tag', 'later-release');
      const s = createSandbox(r.dir, start);
      try {
        const tags = git(s.dir, 'tag');
        expect(tags).toContain('before-run');
        expect(tags).not.toContain('later-release');
      } finally {
        s.cleanup();
      }
    } finally {
      r.cleanup();
    }
  });

  it("checks files out with the repo's own line-ending settings, not the machine's", () => {
    // Git for Windows sets core.autocrlf=true for the whole machine; a repo that turns it off
    // must look the same in the sandbox, or recorded edits stop matching.
    const r = fixtureRepo();
    const t = tempDir();
    const before = process.env.GIT_CONFIG_GLOBAL;
    try {
      writeFileSync(join(r.dir, 'notes.md'), '# Notes\n\n- one\n');
      git(r.dir, 'config', 'core.autocrlf', 'false');
      git(r.dir, 'add', '-A');
      git(r.dir, 'commit', '-qm', 'notes');
      const global = join(t.dir, 'gitconfig');
      writeFileSync(global, '[core]\n\tautocrlf = true\n');
      process.env.GIT_CONFIG_GLOBAL = global;
      const s = createSandbox(r.dir, git(r.dir, 'rev-parse', 'HEAD'));
      try {
        expect(readFileSync(join(s.dir, 'notes.md'), 'utf8')).toBe('# Notes\n\n- one\n');
      } finally {
        s.cleanup();
      }
    } finally {
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = before;
      t.cleanup();
      r.cleanup();
    }
  });

  it('copies the working tree when there is no usable commit, skipping ignored files', () => {
    const r = fixtureRepo();
    try {
      writeFileSync(join(r.dir, '.gitignore'), 'secret.log\n');
      writeFileSync(join(r.dir, 'secret.log'), 'x');
      writeFileSync(join(r.dir, 'untracked.txt'), 'u');
      const s = createSandbox(r.dir, null);
      try {
        expect(s.kind).toBe('copy');
        expect(readFileSync(join(s.dir, 'untracked.txt'), 'utf8')).toBe('u');
        expect(existsSync(join(s.dir, 'secret.log'))).toBe(false);
      } finally {
        s.cleanup();
      }
    } finally {
      r.cleanup();
    }
  });

  it('copies plain folders that are not git repos', () => {
    const t = tempDir();
    try {
      mkdirSync(join(t.dir, 'a', '.git'), { recursive: true });
      writeFileSync(join(t.dir, 'a', 'file.txt'), 'hello');
      const s = createSandbox(join(t.dir, 'a'), 'deadbeef');
      try {
        expect(s.kind).toBe('copy');
        expect(readFileSync(join(s.dir, 'file.txt'), 'utf8')).toBe('hello');
      } finally {
        s.cleanup();
      }
    } finally {
      t.cleanup();
    }
  });

  it('diffs trees', () => {
    const a = new Map([
      ['x', '1'],
      ['y', '2'],
    ]);
    const b = new Map([
      ['x', '1'],
      ['y', '3'],
      ['z', '4'],
    ]);
    expect(diffDigests(a, b)).toEqual(['y differs', 'z unexpected']);
    expect(diffDigests(b, a)).toEqual(['y differs', 'z missing']);
    const t = tempDir();
    try {
      writeFileSync(join(t.dir, 'f'), 'x');
      expect([...treeDigest(t.dir).keys()]).toEqual(['f']);
    } finally {
      t.cleanup();
    }
  });
});

describe('line endings in the tree digest', () => {
  const differs = (autocrlf: string, a: string, b: string) => {
    const t = tempDir();
    try {
      const [x, y] = ['a', 'b'].map((name) => {
        const dir = join(t.dir, name);
        mkdirSync(dir);
        git(dir, 'init', '-q');
        // Set in the repository, so the settings of this machine do not matter.
        git(dir, 'config', 'core.autocrlf', autocrlf);
        writeFileSync(join(dir, 'f'), name === 'a' ? a : b);
        return treeDigest(dir);
      });
      return diffDigests(x!, y!).length > 0;
    } finally {
      t.cleanup();
    }
  };

  it('ignores CRLF against LF only where git does', () => {
    // On Windows `sed -i` writes LF and an edit keeps CRLF; git stores the same file for both.
    expect(differs('true', 'a\r\nb\r\n', 'a\nb\n')).toBe(false);
    expect(differs('input', 'a\r\nb\r\n', 'a\nb\n')).toBe(false);
    expect(differs('false', 'a\r\nb\r\n', 'a\nb\n')).toBe(true);
  });

  it('still sees every other change', () => {
    expect(differs('true', 'a\r\nb\r\n', 'a\nc\n')).toBe(true);
    expect(differs('true', 'a\r\nb\r\n', 'a\nb\n\n')).toBe(true);
    // Binary files, as git tells them apart: a NUL byte, or a CR inside a line.
    expect(differs('true', '\0\r\n', '\0\n')).toBe(true);
    expect(differs('true', 'a\rb\r\n', 'a\rb\n')).toBe(true);
  });
});

describe('verify helpers', () => {
  it('finds refs a recording created', () => {
    expect(
      refsCreatedBy([
        'git tag v1',
        'git tag -d v0',
        'git checkout -b feat',
        'git switch -c x',
        'git branch y',
        'git branch -D z',
        'ls',
      ]),
    ).toEqual({
      tags: ['v1'],
      branches: ['feat', 'x', 'y'],
    });
  });

  it('does not mistake looking at a tag or branch for creating it', () => {
    expect(
      refsCreatedBy([
        'git tag -n v1',
        'git tag -n3 v1',
        'git tag --contains v1',
        'git tag --points-at v1',
        'git tag --merged v1',
        'git tag -v v1',
        'git branch --contains main',
        'git branch --merged main',
        'git branch --set-upstream-to=origin/main main',
      ]),
    ).toEqual({ tags: [], branches: [] });
  });

  it('finds the tag name after a message', () => {
    expect(
      refsCreatedBy(['git tag -a -m "first" v1', 'git tag -am "second" v2', 'git tag -a v3 -m x']),
    ).toEqual({ tags: ['v1', 'v2', 'v3'], branches: [] });
  });

  it('compares traces step by step', () => {
    expect(compareTraces(['sh [1]', 'fs write a'], ['sh [1]', 'fs write a', 'fs write b'])).toEqual(
      ['extra step: fs write b'],
    );
    expect(
      effectTrace([
        { t: 'op', kind: 'fs', effect: 'read', detail: 'read a', outcome: 'ran', durationMs: 1 },
        {
          t: 'op',
          kind: 'http',
          effect: 'external',
          detail: 'POST https://x',
          outcome: 'replayed',
          durationMs: 1,
        },
        {
          t: 'op',
          kind: 'http',
          effect: 'read',
          detail: 'GET https://x',
          outcome: 'replayed',
          durationMs: 1,
        },
      ]),
    ).toEqual(['http POST https://x']);
  });

  it('is inconclusive when the recording cannot replay from the start commit', async () => {
    const r = fixtureRepo();
    try {
      const reference = defineReflex({
        name: 'ref',
        description: 'x',
        run: ({ fs }) => fs.edit('index.js', { old: 'not there', new: 'y' }),
      });
      const v = await verify({
        candidate: reference,
        reference,
        params: {},
        cassette: { version: 1, sh: [], http: [], holes: [] },
        root: r.dir,
        head: git(r.dir, 'rev-parse', 'HEAD'),
      });
      expect(v.status).toBe('inconclusive');
      expect(v.summary).toMatch(/^inconclusive, 0 external effects executed/);
    } finally {
      r.cleanup();
    }
  });
});

describe('extends comparison (tweaks)', () => {
  it('needs every recorded step in order and lists the rest as additions', () => {
    expect(extendsTrace(['a', 'b'], ['a', 'x', 'b', 'y'])).toEqual({
      missing: [],
      added: ['x', 'y'],
    });
    expect(extendsTrace(['a', 'b'], ['b', 'a'])).toEqual({ missing: ['b'], added: ['b'] });
    expect(extendsTrace(['a'], [])).toEqual({ missing: ['a'], added: [] });
  });
});
