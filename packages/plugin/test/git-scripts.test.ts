import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HoleRequest, RunEvent } from '@reflex/runtime/runner';
import { afterEach, describe, expect, it } from 'vitest';
import changelog from '../library/changelog/script.ts';
import cleanBranches from '../library/clean-branches/script.ts';
import commit from '../library/commit/script.ts';
import pr from '../library/pr/script.ts';
import release from '../library/release/script.ts';
import standup from '../library/standup/script.ts';
import sync from '../library/sync/script.ts';
import { files, type Repo, repo, run } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
const fresh = (initial?: Record<string, string>) => {
  const r = repo(initial);
  cleanups.push(r.cleanup);
  return r;
};

/** A stand-in for claude -p that records what each hole was asked. */
function fakeHoles(answers: Record<string, unknown>) {
  const asked: HoleRequest[] = [];
  return {
    asked,
    holes: async (req: HoleRequest) => {
      asked.push(req);
      if (!(req.name in answers)) throw new Error(`unexpected hole ${req.name}`);
      return {
        answer: answers[req.name],
        usage: { inputTokens: 900, outputTokens: 40, costUsd: 0.001 },
      };
    },
  };
}

describe('commit', () => {
  it('stages everything but secrets, writes the message from a compact diff, in the house style', async () => {
    const r = fresh();
    for (const s of [
      'feat(router): add phrase fit',
      'fix(router): handle empty prompts',
      'feat(cli): add rfx import',
      'docs: readme',
      'fix(cli): exit codes',
    ])
      r.commit(s, {
        [s.includes('router')
          ? `packages/router/src/${s.length}.ts`
          : `packages/cli/src/${s.length}.ts`]: s,
      });
    files(r.dir, {
      'packages/router/src/match.ts': 'export function decide() {\n  return 1;\n}\n',
      '.env': 'TOKEN=fake-value-123\n',
    });
    const fake = fakeHoles({
      'commit message': { type: 'feat', subject: 'Add decide helper.', body: '' },
    });
    const res = await run(commit, r.dir, {}, { holes: fake.holes });
    expect(res.status).toBe('ok');
    expect(r.git('log', '-1', '--format=%s')).toBe('feat(router): add decide helper');
    expect(r.git('show', '--stat', '--format=', 'HEAD')).not.toContain('.env');
    expect(r.git('status', '--porcelain')).toBe('?? .env');
    expect(res.logs).toContain('Left out: .env (looks like a secret)');
    const input = fake.asked[0]!.input as { diff: string; typeHint: string | null };
    expect(input.diff).toContain('+export function decide()');
    expect(input.diff.length).toBeLessThan(7000);
  });

  it('writes dependency bumps and whitespace-only changes without any AI', async () => {
    const r = fresh({
      'package.json': '{\n  "name": "x",\n  "devDependencies": {\n    "vitest": "^5.1.1"\n  }\n}\n',
      'src/a.ts': 'export const a = 1;\n',
    });
    files(r.dir, {
      'package.json': '{\n  "name": "x",\n  "devDependencies": {\n    "vitest": "^5.1.2"\n  }\n}\n',
    });
    const noHoles = fakeHoles({});
    expect((await run(commit, r.dir, {}, { holes: noHoles.holes })).status).toBe('ok');
    expect(r.git('log', '-1', '--format=%s')).toBe(
      'build(deps): bump vitest from ^5.1.1 to ^5.1.2',
    );
    files(r.dir, { 'src/a.ts': 'export const a  =  1;\n' });
    expect((await run(commit, r.dir, {}, { holes: noHoles.holes })).status).toBe('ok');
    expect(r.git('log', '-1', '--format=%s')).toBe('style: format src/a.ts');
    expect(noHoles.asked).toEqual([]);
  });

  it('commits only what is staged, takes a given message, and stops on a clean tree', async () => {
    const r = fresh();
    files(r.dir, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
    r.git('add', 'a.txt');
    const res = await run(commit, r.dir, { message: 'Add a' });
    expect(res.status).toBe('ok');
    expect(r.git('show', '--name-only', '--format=', 'HEAD')).toBe('a.txt');
    r.git('add', 'b.txt');
    r.git('commit', '-qm', 'b');
    const clean = await run(commit, r.dir);
    expect(clean.status).toBe('aborted');
    expect(clean.error).toMatch(/working tree is clean/);
  });

  it('holds before pushing', async () => {
    const r = fresh();
    files(r.dir, { 'a.txt': 'a\n' });
    const res = await run(commit, r.dir, { message: 'add a', push: true });
    expect(res.status).toBe('held');
    expect(r.git('log', '-1', '--format=%s')).toBe('add a');
  });
});

/** Branch `feat` with commits on top of main, main pushed to origin. */
function branchRepo(): Repo {
  const r = fresh({ 'src/a.ts': 'export const a = 1;\n' });
  r.git('push', '-q', '-u', 'origin', 'main');
  r.git('remote', 'set-head', 'origin', 'main');
  r.git('switch', '-q', '-c', 'feat');
  return r;
}

describe('pr', () => {
  it('describes a single-commit branch from its own message, with no AI', async () => {
    const r = branchRepo();
    r.commit('feat: add b\n\nWe need b for the export.\n\nCloses #12', {
      'src/b.ts': 'export const b = 2;\n',
      'test/b.test.ts': 'test\n',
    });
    const none = fakeHoles({});
    const res = await run(pr, r.dir, { open: false }, { holes: none.holes });
    expect(res.status).toBe('ok');
    expect(res.returned).toMatchObject({ title: 'feat: add b', url: null });
    const body = (res.returned as { body: string }).body;
    expect(body).toContain('We need b for the export.');
    expect(body).toContain('Added `test/b.test.ts`');
    expect(body).toContain('Closes #12');
    expect(none.asked).toEqual([]);
    expect(readFileSync(join(r.dir, '.reflex/out/pr-body.md'), 'utf8')).toBe(`${body}\n`);
  });

  it('asks the AI for a title and summary of a longer branch, and lists the changes', async () => {
    const r = branchRepo();
    r.commit('feat(api): add list endpoint', { 'src/list.ts': 'x\n' });
    r.commit('fix(api): page size', { 'src/list.ts': 'y\n' });
    const fake = fakeHoles({
      'pull request description': { title: 'Add the list endpoint', summary: 'Adds paging.' },
    });
    const res = await run(pr, r.dir, { open: false }, { holes: fake.holes });
    expect(res.returned).toMatchObject({ title: 'Add the list endpoint' });
    expect((res.returned as { body: string }).body).toBe(
      '## Summary\n\nAdds paging.\n\n## Changes\n\n- Add list endpoint (api)\n- Page size (api)',
    );
    expect((fake.asked[0]!.input as { commits: string[] }).commits).toEqual([
      'feat(api): add list endpoint',
      'fix(api): page size',
    ]);
  });

  it('refuses on the default branch', async () => {
    const r = branchRepo();
    r.git('switch', '-q', 'main');
    const res = await run(pr, r.dir, { open: false });
    expect(res.error).toMatch(/You are on main/);
  });
});

describe('sync', () => {
  it('rebases a local branch onto the updated default branch', async () => {
    const r = branchRepo();
    r.commit('feat: mine', { 'src/mine.ts': 'm\n' });
    r.git('switch', '-q', 'main');
    r.commit('feat: theirs', { 'src/theirs.ts': 't\n' });
    r.git('push', '-q');
    r.git('switch', '-q', 'feat');
    // Git for Windows writes pull.rebase=false into its system config, and sync follows that
    // setting; leave it out to test the choice sync makes on its own.
    const res = await run(sync, r.dir, {}, { env: { GIT_CONFIG_NOSYSTEM: '1' } });
    expect(res.status).toBe('ok');
    expect(res.logs).toMatch(/Rebased feat onto origin\/main: 1 new commit underneath your 1/);
    expect(r.git('log', '--format=%s', '-3')).toBe('feat: mine\nfeat: theirs\nchore: init');
  });

  it('stops on conflicts and says how to go on', async () => {
    const r = branchRepo();
    r.commit('feat: mine', { 'src/a.ts': 'export const a = 2;\n' });
    r.git('switch', '-q', 'main');
    r.commit('feat: theirs', { 'src/a.ts': 'export const a = 3;\n' });
    r.git('push', '-q');
    r.git('switch', '-q', 'feat');
    const res = await run(sync, r.dir, { strategy: 'merge' });
    expect(res.status).toBe('aborted');
    expect(res.error).toMatch(
      /1 file conflicts with origin\/main: src\/a.ts\. Fix them.*git merge --abort/,
    );
    r.git('merge', '--abort');
  });
});

describe('clean-branches', () => {
  it('deletes merged and squash-merged branches and keeps unmerged work', async () => {
    const r = branchRepo();
    r.commit('feat: merged', { 'm.txt': 'm\n' });
    r.git('switch', '-q', 'main');
    r.git('merge', '-q', '--no-ff', '-m', 'merge feat', 'feat');
    r.git('switch', '-q', '-c', 'squashy');
    r.commit('wip 1', { 's.txt': 's1\n' });
    r.commit('wip 2', { 's.txt': 's2\n' });
    r.git('switch', '-q', 'main');
    r.git('merge', '-q', '--squash', 'squashy');
    r.git('commit', '-qm', 'feat: squashed');
    r.git('switch', '-q', '-c', 'open-work');
    r.commit('feat: unfinished', { 'u.txt': 'u\n' });
    r.git('switch', '-q', '-c', 'release/1.x');
    r.git('switch', '-q', 'main');
    r.git('push', '-q');
    const res = await run(cleanBranches, r.dir);
    expect(res.status).toBe('ok');
    const out = res.returned as { deleted: { name: string; why: string }[]; kept: number };
    expect(out.deleted.map((d) => [d.name, d.why]).sort()).toEqual([
      ['feat', 'merged'],
      ['squashy', 'squash-merged'],
    ]);
    expect(out.kept).toBe(1);
    expect(r.git('branch', '--format=%(refname:short)').split('\n').sort()).toEqual([
      'main',
      'open-work',
      'release/1.x',
    ]);
    expect(res.logs).toMatch(/restore: git branch squashy [0-9a-f]{12}/);
  });
});

describe('standup', () => {
  it('groups my commits by day and kind and mentions work in progress', async () => {
    const r = fresh();
    r.commit('feat(api): add search');
    r.commit('fix: crash on empty input');
    r.commit('Update docs');
    r.git(
      '-c',
      'user.email=other@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'feat: not mine',
    );
    files(r.dir, { 'wip.txt': 'x\n' });
    const res = await run(standup, r.dir, { period: 'today' });
    expect(res.status).toBe('ok');
    const text = (res.returned as { text: string }).text;
    expect(text).toMatch(/^4 commits today/);
    expect(text).toContain('- Features: Add search (api)');
    expect(text).toContain('- Fixes: Crash on empty input');
    expect(text).toContain('- Other: Init; Update docs');
    expect(text).not.toContain('not mine');
    expect(text).toContain('In progress: 1 uncommitted file on main');
  });
});

describe('changelog', () => {
  it('adds what changed since the last tag in Keep a Changelog form, and skips repeats', async () => {
    const r = fresh();
    r.git('remote', 'set-url', 'origin', 'git@github.com:o/r.git');
    r.git('tag', 'v1.0.0');
    r.commit('feat: add export (#7)');
    r.commit('fix: wrong totals');
    r.commit('chore: bump deps');
    const res = await run(changelog, r.dir);
    expect(res.returned).toEqual({ added: 2, since: 'v1.0.0' });
    const text = readFileSync(join(r.dir, 'CHANGELOG.md'), 'utf8');
    expect(text).toContain(
      '## [Unreleased]\n\n### Added\n\n- Add export ([#7](https://github.com/o/r/issues/7))\n\n### Fixed\n\n- Wrong totals\n',
    );
    const again = await run(changelog, r.dir);
    expect(again.returned).toEqual({ added: 0, since: 'v1.0.0' });
  });

  it('keeps a flat changelog flat and starts after its last edit', async () => {
    const r = fresh({ 'CHANGELOG.md': '# Changelog\n\n## 0.1.0 (unreleased)\n\n- First thing\n' });
    r.commit('feat: second thing');
    const res = await run(changelog, r.dir);
    expect(res.returned).toMatchObject({ added: 1 });
    expect(readFileSync(join(r.dir, 'CHANGELOG.md'), 'utf8')).toBe(
      '# Changelog\n\n## 0.1.0 (unreleased)\n\n- Second thing\n- First thing\n',
    );
  });
});

describe('release', () => {
  const setup = () => {
    const r = fresh({
      'package.json': '{\n  "name": "fx",\n  "version": "1.2.3"\n}\n',
      'package-lock.json':
        '{\n  "name": "fx",\n  "version": "1.2.3",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "fx",\n      "version": "1.2.3"\n    }\n  }\n}\n',
    });
    r.git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
    r.git('push', '-q', '-u', 'origin', 'main', '--tags');
    r.git('remote', 'set-head', 'origin', 'main');
    return r;
  };

  it('infers a minor bump, edits the version files, cuts the changelog, commits and tags', async () => {
    const r = setup();
    r.commit('feat: add exports');
    r.commit('fix: off by one');
    const res = await run(release, r.dir, { push: false });
    expect(res.status).toBe('ok');
    expect(res.returned).toEqual({
      version: '1.3.0',
      tag: 'v1.3.0',
      files: ['package.json', 'package-lock.json', 'CHANGELOG.md'],
    });
    expect(JSON.parse(readFileSync(join(r.dir, 'package-lock.json'), 'utf8'))).toMatchObject({
      version: '1.3.0',
      packages: { '': { version: '1.3.0' } },
    });
    expect(readFileSync(join(r.dir, 'package.json'), 'utf8')).toBe(
      '{\n  "name": "fx",\n  "version": "1.3.0"\n}\n',
    );
    const cl = readFileSync(join(r.dir, 'CHANGELOG.md'), 'utf8');
    expect(cl).toMatch(
      /## \[Unreleased\]\n\n## \[1\.3\.0\] - \d{4}-\d{2}-\d{2}\n\n### Added\n\n- Add exports\n\n### Fixed\n\n- Off by one/,
    );
    expect(r.git('log', '-1', '--format=%s')).toBe('chore(release): 1.3.0');
    expect(r.git('cat-file', '-t', 'v1.3.0')).toBe('tag');
    expect(r.git('status', '--porcelain')).toBe('');
  });

  it('holds before pushing, and on resume (rfx yes) pushes without redoing anything', async () => {
    const r = setup();
    r.commit('fix: small');
    const events: RunEvent[] = [];
    const held = await run(release, r.dir, {}, { onEvent: (e) => events.push(e) });
    expect(held.status).toBe('held');
    expect(r.git('tag', '--list', 'v1.2.4')).toBe('v1.2.4');
    expect(r.git('ls-remote', '--tags', 'origin')).not.toContain('v1.2.4');
    const resumed = await run(release, r.dir, {}, { resumeFrom: events, allowExternal: true });
    expect(resumed.status).toBe('ok');
    expect(resumed.steps.filter((s) => !s.replayed).map((s) => s.name)).toEqual(['push v1.2.4']);
    expect(r.git('ls-remote', '--tags', 'origin')).toContain('v1.2.4');
    expect(r.git('ls-remote', 'origin', 'main').split('\t')[0]).toBe(r.git('rev-parse', 'HEAD'));
  });

  it('refuses when nothing user-facing changed, or the tree is dirty', async () => {
    const r = setup();
    r.commit('docs: typo');
    const res = await run(release, r.dir, { push: false });
    expect(res.error).toMatch(/Nothing user-facing since v1\.2\.3/);
    files(r.dir, { 'x.txt': 'x' });
    expect((await run(release, r.dir, { push: false })).error).toMatch(/Commit or stash/);
  });
});
