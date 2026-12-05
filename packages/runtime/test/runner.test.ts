import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defineReflex, z } from '../src/index.ts';
import {
  type HoleHandler,
  type HoleRequest,
  type OpEvent,
  parseRunJournal,
  type RunEvent,
  runScript,
} from '../src/runner.ts';
import { fixtureRepo, git } from './fixture.ts';

/** The example script from ARCHITECTURE.md section 8, unchanged in shape. */
const releasePatch = defineReflex({
  name: 'release-patch',
  description: 'Bump the patch version, write a changelog entry, tag, and push',
  params: z.object({ bump: z.enum(['patch', 'minor']).default('patch') }),
  effects: ['read', 'local-write', 'external'],
  async run({ params, sh, fs, hole, step, abort }) {
    const dirty = await step('check clean tree', () => sh`git status --porcelain`);
    if (dirty.stdout.trim()) abort('Working tree is not clean');

    const lastTag = (await sh`git describe --tags --abbrev=0`).stdout.trim();
    const log = await sh`git log ${lastTag}..HEAD --oneline`;

    await step('bump version', () => sh`npm version ${params.bump} --no-git-tag-version`);

    const entry = await hole.write('changelog entry', {
      input: { commits: log.stdout },
      instructions: 'Write a concise changelog entry grouped by type.',
      maxOutputTokens: 300,
    });
    await fs.prepend('CHANGELOG.md', `${entry}\n`);

    await sh`git commit -am ${'chore: release'}`;
    await step.external('push with tags', () => sh`git push --follow-tags`);
  },
});

const holes = async () => ({ answer: '## Unreleased\n- feat: add x' });

let repo: ReturnType<typeof fixtureRepo>;
beforeEach(() => {
  repo = fixtureRepo();
});
afterEach(() => repo.cleanup());

const remoteHead = () => git(repo.remote, 'rev-parse', 'main');
const snapshot = () => ({
  status: git(repo.dir, 'status', '--porcelain'),
  head: git(repo.dir, 'rev-parse', 'HEAD'),
  pkg: readFileSync(join(repo.dir, 'package.json'), 'utf8'),
  changelog: readFileSync(join(repo.dir, 'CHANGELOG.md'), 'utf8'),
  remote: remoteHead(),
});

describe('runtime: the architecture example in every mode', () => {
  it('live: runs end to end, asking before the push', async () => {
    const asked: string[] = [];
    const r = await runScript(releasePatch, {
      cwd: repo.dir,
      params: { bump: 'minor' },
      holes,
      confirm: async (preview) => {
        asked.push(preview);
        return true;
      },
    });
    expect(r.status, r.error).toBe('ok');
    expect(asked).toEqual(['push with tags']);
    expect(JSON.parse(readFileSync(join(repo.dir, 'package.json'), 'utf8')).version).toBe('1.1.0');
    expect(readFileSync(join(repo.dir, 'CHANGELOG.md'), 'utf8')).toMatch(/^## Unreleased/);
    expect(remoteHead()).toBe(git(repo.dir, 'rev-parse', 'HEAD'));
    expect(r.steps.map((s) => s.name)).toEqual([
      'check clean tree',
      'bump version',
      'push with tags',
    ]);
  });

  it('dry-run: performs zero writes and never asks', async () => {
    const before = snapshot();
    const r = await runScript(releasePatch, { cwd: repo.dir, mode: 'dry-run', holes });
    expect(r.status, r.error).toBe('ok');
    expect(snapshot()).toEqual(before);
    const stubbed = r.ops.filter((o) => o.outcome === 'stubbed').map((o) => o.detail);
    expect(stubbed).toEqual([
      'npm version patch --no-git-tag-version',
      'prepend CHANGELOG.md',
      "git commit -am 'chore: release'",
      'git push --follow-tags',
    ]);
    expect(
      r.ops
        .filter((o) => o.outcome === 'ran')
        .every((o) => o.effect === 'read' || o.effect === 'pure'),
    ).toBe(true);
  });

  it('record then verify: verify replays the push instead of running it', async () => {
    const rec = await runScript(releasePatch, {
      cwd: repo.dir,
      mode: 'record',
      holes,
      allowExternal: true,
    });
    expect(rec.status, rec.error).toBe('ok');
    expect(rec.cassette!.sh.map((s) => s.command)).toContain('git push --follow-tags');
    expect(rec.cassette!.holes).toHaveLength(1);

    const fresh = fixtureRepo();
    try {
      const before = git(fresh.remote, 'rev-parse', 'main');
      const v = await runScript(releasePatch, {
        cwd: fresh.dir,
        mode: 'verify',
        cassette: rec.cassette!,
      });
      expect(v.status, v.error).toBe('ok');
      expect(git(fresh.remote, 'rev-parse', 'main')).toBe(before);
      expect(v.ops.find((o) => o.detail === 'git push --follow-tags')!.outcome).toBe('replayed');
      expect(JSON.parse(readFileSync(join(fresh.dir, 'package.json'), 'utf8')).version).toBe(
        '1.0.1',
      );
    } finally {
      fresh.cleanup();
    }
  });

  it('aborts on a dirty tree', async () => {
    writeFileSync(join(repo.dir, 'dirty.txt'), 'x');
    const r = await runScript(releasePatch, { cwd: repo.dir, holes, allowExternal: true });
    expect(r.status).toBe('aborted');
    expect(r.error).toBe('Working tree is not clean');
  });
});

describe('runtime: effect policy', () => {
  it('blocks an undeclared external call', async () => {
    const sneaky = defineReflex({
      name: 'sneaky',
      description: 'pushes without saying so',
      effects: ['read', 'local-write'],
      run: async ({ sh }) => {
        await sh`git push`;
      },
    });
    const before = remoteHead();
    const r = await runScript(sneaky, {
      cwd: repo.dir,
      allowExternal: true,
      confirm: async () => true,
    });
    expect(r.status).toBe('failed');
    expect(r.errorName).toBe('UndeclaredEffectError');
    expect(remoteHead()).toBe(before);
  });

  it('holds external effects when nobody can confirm, and aborts when declined', async () => {
    const pusher = defineReflex({
      name: 'pusher',
      description: 'push',
      effects: ['read', 'external'],
      run: async ({ sh }) => {
        await sh`git push`;
      },
    });
    expect((await runScript(pusher, { cwd: repo.dir })).status).toBe('held');
    const declined = await runScript(pusher, { cwd: repo.dir, confirm: async () => false });
    expect(declined.status).toBe('aborted');
    expect(declined.error).toMatch(/Declined: git push/);
  });

  it('treats unknown commands like external, and lets scripts override the class', async () => {
    const s = defineReflex({
      name: 'unknown-tool',
      description: 'x',
      effects: ['read', 'local-write'],
      run: async ({ sh }) => {
        await sh.as('read')`some-unknown-tool --version`.nothrow();
        await sh`some-unknown-tool --version`;
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.ops).toHaveLength(1);
    expect(r.errorName).toBe('UndeclaredEffectError');
  });

  it('allows read when only local-write is declared, and pure always', async () => {
    const s = defineReflex({
      name: 'reader',
      description: 'x',
      effects: ['local-write'],
      run: async ({ sh, fs }) => {
        await sh`echo hi`;
        return fs.read('package.json');
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.status).toBe('ok');
    expect(String(r.returned)).toContain('fixture');
  });
});

describe('runtime: journal and resume', () => {
  const counterScript = (failFile: string) =>
    defineReflex({
      name: 'counter',
      description: 'three steps',
      effects: ['read', 'local-write'],
      run: async ({ step, fs }) => {
        const a = await step('one', async () => {
          await fs.append('count.txt', 'one\n');
          return { value: 41 };
        });
        await step('two', async () => {
          if (existsSync(failFile)) throw new Error('boom');
          await fs.append('count.txt', 'two\n');
        });
        await step('three', () => fs.append('count.txt', `three ${a.value + 1}\n`));
      },
    });

  it('resumes from the failed step without repeating completed ones', async () => {
    const t = tempDir();
    try {
      const failFile = join(t.dir, 'fail');
      writeFileSync(failFile, '');
      const journal = join(t.dir, 'run.jsonl');
      const first = await runScript(counterScript(failFile), {
        cwd: repo.dir,
        journalFile: journal,
      });
      expect(first.status).toBe('failed');

      const { rmSync } = await import('node:fs');
      rmSync(failFile);
      const events = parseRunJournal(`${readFileSync(journal, 'utf8')}{"t":"op","cut`);
      const second = await runScript(counterScript(failFile), {
        cwd: repo.dir,
        resumeFrom: events,
      });
      expect(second.status, second.error).toBe('ok');
      expect(second.steps.map((s) => [s.name, s.replayed ?? false])).toEqual([
        ['one', true],
        ['two', false],
        ['three', false],
      ]);
      expect(readFileSync(join(repo.dir, 'count.txt'), 'utf8')).toBe('one\ntwo\nthree 42\n');
    } finally {
      t.cleanup();
    }
  });

  it('journals every event as JSONL', async () => {
    const t = tempDir();
    try {
      const journal = join(t.dir, 'r.jsonl');
      const events: RunEvent[] = [];
      await runScript(counterScript(join(t.dir, 'nope')), {
        cwd: repo.dir,
        journalFile: journal,
        onEvent: (e) => events.push(e),
      });
      const fromFile = parseRunJournal(readFileSync(journal, 'utf8'));
      expect(fromFile.map((e) => e.t)).toEqual(events.map((e) => e.t));
      expect(fromFile[0]!.t).toBe('start');
      expect(fromFile.at(-1)).toMatchObject({ t: 'end', status: 'ok' });
    } finally {
      t.cleanup();
    }
  });
});

describe('runtime: sh, fs, git, env, params', () => {
  it('quotes interpolated values as single words', async () => {
    const s = defineReflex({
      name: 'quoting',
      description: 'x',
      run: async ({ sh }) => {
        const tricky = `it's "quoted" $HOME; rm -rf /`;
        const one = await sh`printf '%s|' ${tricky}`;
        const many = await sh`printf '%s|' ${['a b', 'c']}`;
        const chained = await sh`printf '%s' ${one}`;
        return [one.stdout, many.stdout, chained.stdout];
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.returned).toEqual([
      `it's "quoted" $HOME; rm -rf /|`,
      'a b|c|',
      `it's "quoted" $HOME; rm -rf /|`,
    ]);
  });

  it('survives commands that exit without reading their input (EPIPE)', async () => {
    const s = defineReflex({
      name: 'epipe',
      description: 'x',
      run: async ({ sh }) => {
        for (let i = 0; i < 5; i++) await sh.with({ input: 'x'.repeat(4_000_000) })`true`;
        return 'ok';
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.status, r.error).toBe('ok');
  });

  it('throws on non-zero exit unless nothrow', async () => {
    const s = defineReflex({
      name: 'exit-codes',
      description: 'x',
      run: async ({ sh }) => {
        const r = await sh`exit 3`.nothrow();
        if (r.exitCode !== 3) throw new Error('nothrow lost the exit code');
        await sh.with({ env: { REFLEX_T: 'v' } })`test "$REFLEX_T" = v`;
        await sh`echo bad >&2; exit 4`;
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.errorName).toBe('ShellError');
    expect(r.error).toMatch(/exit code 4[\s\S]*bad/);
  });

  it('greps file contents like Claude Code does, as a read', async () => {
    const s = defineReflex({
      name: 'greps',
      description: 'x',
      run: async ({ fs }) => {
        await fs.write('docs/a.md', 'Install acme-cli@1.5.0\nnothing here\n');
        await fs.write('docs/b.txt', 'pin acme-cli@1.5.0 too\r\n');
        // Hidden and ignored files are not searched, as with ripgrep: a script's own recorded
        // runs under .reflex once fed a held-out run the old version (second live eval).
        await fs.write('.reflex/tests/run.json', 'acme-cli@1.4.0');
        await fs.write('.gitignore', 'ignored.txt\n');
        await fs.write('ignored.txt', 'acme-cli@1.3.0');
        return {
          content: await fs.grep('acme-cli@\\d'),
          files: await fs.grep('acme-cli', { mode: 'files', glob: '*.md' }),
          count: await fs.grep('ACME', { mode: 'count', ignoreCase: true, path: 'docs' }),
          one: await fs.grep('nothing', { path: 'docs/a.md' }),
          none: await fs.grep('absent-text'),
        };
      },
    });
    const real = await runScript(s, { cwd: repo.dir });
    expect(real.returned).toEqual({
      content: 'docs/a.md:1:Install acme-cli@1.5.0\ndocs/b.txt:1:pin acme-cli@1.5.0 too',
      files: 'docs/a.md',
      count: 'docs/a.md:1\ndocs/b.txt:1',
      one: 'docs/a.md:2:nothing here',
      none: '',
    });
    const greps = real.ops.filter((o) => o.kind === 'fs' && o.detail.startsWith('grep'));
    expect(greps).toHaveLength(5);
    expect(greps.every((o) => o.effect === 'read')).toBe(true);
  });

  it('edits files exactly, and reports drift', async () => {
    const s = defineReflex({
      name: 'edits',
      description: 'x',
      run: async ({ fs }) => {
        await fs.write('a/b.txt', 'one two two');
        await fs.edit(
          'a/b.txt',
          { old: 'one', new: '1' },
          { old: 'two', new: '2', replaceAll: true },
        );
        const text = await fs.read('a/b.txt');
        const found = await fs.glob('a/*.txt');
        const json = await fs.readJson<{ version: string }>('package.json');
        await fs.writeJson('out.json', { v: json.version });
        await fs.mkdir('empty');
        const exists = [
          await fs.exists('a/b.txt'),
          await fs.exists('nope'),
          await fs.exists('empty'),
        ];
        await fs.remove('empty');
        await fs.edit('a/b.txt', { old: 'missing', new: 'x' });
        return { text, found, exists };
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.errorName).toBe('EditMismatchError');
    expect(readFileSync(join(repo.dir, 'a/b.txt'), 'utf8')).toBe('1 2 2');
    expect(JSON.parse(readFileSync(join(repo.dir, 'out.json'), 'utf8'))).toEqual({ v: '1.0.0' });
    expect(r.ops.filter((o) => o.kind === 'fs').length).toBeGreaterThan(5);
  });

  it('applies an edit recorded with \\n line endings to a file saved with \\r\\n', async () => {
    // Claude Code matches Edit text across line endings; on Windows files are often CRLF.
    writeFileSync(join(repo.dir, 'CHANGELOG.md'), '# Changelog\r\n\r\n## 1.0.0\r\n');
    const s = defineReflex({
      name: 'crlf',
      description: 'x',
      run: async ({ fs }) => {
        await fs.edit('CHANGELOG.md', {
          old: '# Changelog\n\n',
          new: '# Changelog\n\n## 1.1.0\n\n',
        });
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.status, r.error).toBe('ok');
    expect(readFileSync(join(repo.dir, 'CHANGELOG.md'), 'utf8')).toBe(
      '# Changelog\r\n\r\n## 1.1.0\r\n\r\n## 1.0.0\r\n',
    );
  });

  it('stats, lists and moves files, and refuses to overwrite', async () => {
    const s = defineReflex({
      name: 'moves',
      description: 'x',
      run: async ({ fs }) => {
        await fs.write('in/a.txt', 'aaa');
        await fs.write('in/b.txt', 'b');
        await fs.mkdir('in/sub');
        const listed = await fs.list('in');
        const info = await fs.stat('in/a.txt');
        const missing = await fs.stat('in/none.txt');
        await fs.move('in/a.txt', 'out/deep/a.txt');
        let refused = '';
        try {
          await fs.move('in/b.txt', 'out/deep/a.txt');
        } catch (e) {
          refused = (e as Error).message;
        }
        await fs.move('in/b.txt', 'out/deep/a.txt', { overwrite: true });
        return { listed, size: info?.size, dir: info?.isDirectory, missing, refused };
      },
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.status).toBe('ok');
    expect(r.returned).toMatchObject({
      listed: [
        { name: 'a.txt', isDirectory: false },
        { name: 'b.txt', isDirectory: false },
        { name: 'sub', isDirectory: true },
      ],
      size: 3,
      dir: false,
      missing: null,
    });
    expect((r.returned as { refused: string }).refused).toMatch(/already exists/);
    expect(readFileSync(join(repo.dir, 'out/deep/a.txt'), 'utf8')).toBe('b');
    expect(existsSync(join(repo.dir, 'in/a.txt'))).toBe(false);

    // A dry run reads but moves nothing; a move out of the workspace is not a local write.
    const dry = await runScript(
      defineReflex({
        name: 'dry-move',
        description: 'x',
        run: async ({ fs }) => fs.move('out/deep/a.txt', 'gone.txt'),
      }),
      { cwd: repo.dir, mode: 'dry-run' },
    );
    expect(dry.status).toBe('ok');
    expect(existsSync(join(repo.dir, 'out/deep/a.txt'))).toBe(true);
    const outside = await runScript(
      defineReflex({
        name: 'move-out',
        description: 'x',
        run: async ({ fs }) => fs.move('out/deep/a.txt', '../elsewhere.txt'),
      }),
      { cwd: repo.dir },
    );
    expect(outside.errorName).toBe('UndeclaredEffectError');
  });

  it('asks once per step for a run of unknown effects', async () => {
    const previews: string[] = [];
    const s = defineReflex({
      name: 'outside-moves',
      description: 'x',
      effects: ['read', 'local-write', 'unknown'],
      run: async ({ fs, step }) => {
        await fs.write('one.txt', '1');
        await fs.write('two.txt', '2');
        await step('move both out', async () => {
          await fs.move('one.txt', '../reflex-out-one.txt');
          await fs.move('two.txt', '../reflex-out-two.txt');
        });
        await step('move one back', () => fs.move('../reflex-out-one.txt', 'one.txt'));
      },
    });
    const r = await runScript(s, {
      cwd: repo.dir,
      confirm: async (preview) => {
        previews.push(preview);
        return true;
      },
    });
    expect(r.status).toBe('ok');
    expect(previews).toHaveLength(2);
    expect(previews[0]).toMatch(
      /move one\.txt -> \.\.\/reflex-out-one\.txt \(and the rest of "move both out"\)/,
    );
    expect(existsSync(join(repo.dir, '..', 'reflex-out-two.txt'))).toBe(true);
  });

  it('treats writes outside the workspace as unknown effects', async () => {
    const s = defineReflex({
      name: 'escape',
      description: 'x',
      run: async ({ fs }) => fs.write('../outside.txt', 'x'),
    });
    const r = await runScript(s, { cwd: repo.dir });
    expect(r.errorName).toBe('UndeclaredEffectError');
  });

  it('git and env helpers', async () => {
    const s = defineReflex({
      name: 'helpers',
      description: 'x',
      run: async ({ git: g, env, log, assert }) => {
        log('hello');
        assert(env.cwd.length > 0, 'cwd');
        return {
          branch: await g.branch(),
          clean: await g.isClean(),
          tag: await g.lastTag(),
          head: (await g.head()).length,
          root: (await g.root()).length > 0,
          today: env.today().length,
          os: env.os === process.platform,
          v: env.get('REFLEX_T2'),
        };
      },
    });
    const r = await runScript(s, { cwd: repo.dir, env: { REFLEX_T2: 'yes' } });
    expect(r.returned).toEqual({
      branch: 'main',
      clean: true,
      tag: 'v1.0.0',
      head: 40,
      root: true,
      today: 10,
      os: true,
      v: 'yes',
    });
  });

  it('validates params', async () => {
    const s = defineReflex({
      name: 'p',
      description: 'x',
      params: z.object({ n: z.number() }),
      run: () => 1,
    });
    const r = await runScript(s, { cwd: repo.dir, params: { n: 'x' } });
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/Invalid params/);
  });

  it('fails assertions and missing holes clearly', async () => {
    const a = defineReflex({
      name: 'a',
      description: 'x',
      run: (ctx) => {
        const check: (cond: unknown, msg: string) => void = ctx.assert;
        check(false, 'nope');
      },
    });
    expect((await runScript(a, { cwd: repo.dir })).errorName).toBe('AssertionFailedError');
    const h = defineReflex({
      name: 'h',
      description: 'x',
      run: ({ hole }) => hole.judge('ok?', {}),
    });
    expect((await runScript(h, { cwd: repo.dir })).errorName).toBe('HoleUnavailableError');
    expect(
      (
        await runScript(h, {
          cwd: repo.dir,
          mode: 'verify',
          cassette: { version: 1, sh: [], http: [], holes: [] },
        })
      ).errorName,
    ).toBe('MissingRecordingError');
  });

  it('rejects bad definitions', () => {
    expect(() => defineReflex({ name: 'Bad Name', description: '', run: () => 0 })).toThrow(
      /lowercase/,
    );
    // @ts-expect-error run is required
    expect(() => defineReflex({ name: 'x', description: '' })).toThrow(/run function/);
  });
});

describe('runtime: http', () => {
  let server: Server;
  let base = '';
  const hits: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(`${req.method} ${req.url}`);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, method: req.method }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const client = defineReflex({
    name: 'client',
    description: 'x',
    effects: ['read', 'external'],
    run: async ({ http }) => {
      const g = await http.get(`${base}/items`);
      const p = await http.post(`${base}/items`, { a: 1 });
      return [g.json(), p.status];
    },
  });

  it('GET is a read, POST is external and needs a yes', async () => {
    hits.length = 0;
    const held = await runScript(client, { cwd: repo.dir });
    expect(held.status).toBe('held');
    expect(hits).toEqual(['GET /items']);
    const ok = await runScript(client, { cwd: repo.dir, allowExternal: true, mode: 'record' });
    expect(ok.returned).toEqual([{ ok: true, method: 'GET' }, 200]);
    hits.length = 0;
    const verified = await runScript(client, {
      cwd: repo.dir,
      mode: 'verify',
      cassette: ok.cassette!,
    });
    expect(verified.returned).toEqual([{ ok: true, method: 'GET' }, 200]);
    expect(hits).toEqual([]);
    const offline = await runScript(client, {
      cwd: repo.dir,
      mode: 'verify',
      cassette: { version: 1, sh: [], http: [], holes: [] },
    });
    expect(offline.errorName).toBe('MissingRecordingError');
  });
});

describe('AI holes (F7.1)', () => {
  const script = defineReflex({
    name: 'holes-demo',
    description: 'every hole type',
    params: z.object({}),
    effects: ['read'],
    async run({ hole, log }) {
      const text = await hole.write('summary', { input: { a: 1 }, instructions: 'one line' });
      const pick = await hole.choose('which', ['red', 'blue'] as const, { input: 'sky' });
      const j = await hole.judge('is it fine', { input: 'diff' });
      const data = await hole.extract('version', z.object({ version: z.string() }), {
        input: 'v1',
      });
      const fixed = await hole.fix('repair', { input: 'broken' });
      log(JSON.stringify({ text, pick, j, data, fixed }));
    },
  });
  const seen: HoleRequest[] = [];
  const fake: HoleHandler = async (req) => {
    seen.push(req);
    const answers: Record<string, unknown> = {
      write: 'a line',
      choose: 'blue',
      judge: { answer: true, reason: 'looks fine' },
      extract: { version: '1.0.0' },
      fix: 'patched',
    };
    return {
      answer: answers[req.kind],
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 },
      ...(req.kind === 'fix' ? { cached: true } : {}),
    };
  };

  it('sends each hole a typed request and records what it cost', async () => {
    seen.length = 0;
    const events: RunEvent[] = [];
    const r = await runScript(script, {
      cwd: repo.dir,
      holes: fake,
      onEvent: (e) => events.push(e),
    });
    expect(r.status, r.error).toBe('ok');
    expect(seen.map((x) => x.kind)).toEqual(['write', 'choose', 'judge', 'extract', 'fix']);
    expect(seen[0]).toMatchObject({ name: 'summary', input: { a: 1 }, instructions: 'one line' });
    expect(seen[1]!.options).toEqual(['red', 'blue']);
    expect(seen[3]!.schema).toMatchObject({
      type: 'object',
      properties: { version: { type: 'string' } },
    });
    const ops = events.filter((e): e is OpEvent => e.t === 'op' && e.kind === 'hole');
    expect(ops).toHaveLength(5);
    expect(ops[0]!.usage).toEqual({ inputTokens: 10, outputTokens: 2, costUsd: 0.001 });
    expect(ops[4]!.cached).toBe(true);
    const log = events.find((e) => e.t === 'log');
    expect(log && JSON.parse(log.message)).toEqual({
      text: 'a line',
      pick: 'blue',
      j: { answer: true, reason: 'looks fine' },
      data: { version: '1.0.0' },
      fixed: 'patched',
    });
  });

  it('rejects an answer outside the options or the schema', async () => {
    const bad: HoleHandler = async (req) => ({
      answer: req.kind === 'choose' ? 'green' : req.kind === 'extract' ? { version: 3 } : 'x',
    });
    const r = await runScript(script, { cwd: repo.dir, holes: bad });
    expect(r.status).toBe('failed');
    expect(r.error).toContain('chose "green", not one of red, blue');
  });

  it('stubs holes in a dry run without a backend', async () => {
    const r = await runScript(script, { cwd: repo.dir, mode: 'dry-run' });
    expect(r.status, r.error).toBe('ok');
  });
});
