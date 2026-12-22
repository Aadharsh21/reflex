import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findRepeats } from '@reflex/compiler/cluster';
import { compileCluster } from '@reflex/compiler/unify';
import { type DefinedReflex, isDefinedReflex } from '@reflex/runtime';
import { describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';
import { verifyAll } from '../src/verify.ts';
import { recordTask } from './record.ts';

const GENERATED = fileURLToPath(new URL('./.generated/', import.meta.url));
mkdirSync(GENERATED, { recursive: true });
let n = 0;
async function load(source: string): Promise<DefinedReflex> {
  const file = join(GENERATED, `m5-${process.pid}-${n++}.ts`);
  writeFileSync(file, source);
  const mod = (await import(pathToFileURL(file).href)) as { default: unknown };
  if (!isDefinedReflex(mod.default)) throw new Error('not a reflex');
  return mod.default;
}

describe('M5: a task done twice becomes one verified script', () => {
  it('tag and push, done for two versions', async () => {
    const r = fixtureRepo();
    try {
      const e1 = recordTask(
        r.dir,
        'tag v2.3.0 and push it',
        [{ bash: 'git tag v2.3.0' }, { bash: 'git push origin v2.3.0' }],
        'Done.',
        1_000_000,
      );
      const e2 = recordTask(
        r.dir,
        'create tag v2.4.1 and push the tag',
        [{ bash: 'git tag v2.4.1' }, { bash: 'git push origin v2.4.1' }],
        'Done.',
        2_000_000,
      );
      const [cluster] = findRepeats([e1, e2]);
      expect(cluster?.episodes).toHaveLength(2);
      const c = compileCluster(cluster!.episodes);
      if (!c.ok) throw new Error(c.reason);
      const tagsBefore = git(r.remote, 'tag');
      const v = await verifyAll({
        candidate: await load(c.source),
        episodes: await Promise.all(
          c.episodes.map(async (e) => ({
            reference: await load(e.literalSource),
            params: e.params,
            cassette: e.cassette,
            root: e.episode.repo.root,
            head: e.episode.repo.head,
          })),
        ),
      });
      expect(v.summary, v.mismatches.join('\n')).toMatch(
        /^verified 2\/2 episodes, 0 external effects executed/,
      );
      expect(git(r.remote, 'tag')).toBe(tagsBefore);
    } finally {
      r.cleanup();
    }
  }, 120_000);

  it('a run that first looks at an existing tag still verifies', async () => {
    const r = fixtureRepo();
    try {
      git(r.dir, 'tag', '-a', 'v1.3.0', '-m', 'v1.3.0');
      const e1 = recordTask(
        r.dir,
        'tag v2.3.0',
        [{ bash: 'git tag -n v1.3.0 && git cat-file -t v1.3.0' }, { bash: 'git tag v2.3.0' }],
        'Done.',
        1_000_000,
      );
      const e2 = recordTask(r.dir, 'tag v2.4.1', [{ bash: 'git tag v2.4.1' }], 'Done.', 2_000_000);
      const [cluster] = findRepeats([e1, e2]);
      const c = compileCluster(cluster!.episodes);
      if (!c.ok) throw new Error(c.reason);
      const v = await verifyAll({
        candidate: await load(c.source),
        episodes: await Promise.all(
          c.episodes.map(async (e) => ({
            reference: await load(e.literalSource),
            params: e.params,
            cassette: e.cassette,
            root: e.episode.repo.root,
            head: e.episode.repo.head,
          })),
        ),
      });
      expect(v.summary, v.mismatches.join('\n')).toMatch(/^verified 2\/2 episodes/);
    } finally {
      r.cleanup();
    }
  }, 120_000);

  it('weekly report written twice: since becomes a param, the text an AI hole', async () => {
    const r = fixtureRepo();
    try {
      git(r.dir, 'tag', 'v1.1.0');
      writeFileSync(join(r.dir, 'b.js'), 'b');
      git(r.dir, 'add', '-A');
      git(r.dir, 'commit', '-q', '-m', 'feat: export-to-csv button');
      const report = (since: string, body: string, at: number) =>
        recordTask(
          r.dir,
          `write the weekly report of commits since ${since}`,
          [
            { bash: `git log ${since}..HEAD --pretty=format:%s` },
            { write: 'reports/weekly.md', content: `# Weekly report\n\n${body}\n` },
          ],
          'Done.',
          at,
        );
      const e1 = report('v1.0.0', '- feat: add x\n- feat: export-to-csv button', 1_000_000);
      git(r.dir, 'add', '-A');
      git(r.dir, 'commit', '-q', '-m', 'docs: report');
      const e2 = report('v1.1.0', '- feat: export-to-csv button\n- docs: report', 2_000_000);
      const c = compileCluster([e1, e2]);
      if (!c.ok) throw new Error(c.reason);
      expect(c.plan.bindings.map((b) => `${b.kind}:${b.name}`).sort()).toEqual([
        'judgment:content',
        'param:since',
      ]);
      const v = await verifyAll({
        candidate: await load(c.source),
        episodes: await Promise.all(
          c.episodes.map(async (e) => ({
            reference: await load(e.literalSource),
            params: e.params,
            cassette: e.cassette,
            root: e.episode.repo.root,
            head: e.episode.repo.head,
          })),
        ),
      });
      expect(v.status, v.mismatches.join('\n')).toBe('verified');
      expect(v.verifiedEpisodes).toBe(2);
    } finally {
      r.cleanup();
    }
  }, 120_000);

  it('a step needed only sometimes becomes a branch, verified against both kinds of run', async () => {
    const r = fixtureRepo();
    try {
      const commit = (file: string, body: string, msg: string) => {
        writeFileSync(join(r.dir, file), body);
        git(r.dir, 'add', '-A');
        git(r.dir, 'commit', '-q', '-m', msg);
      };
      const run = (needsInstall: boolean, at: number) =>
        recordTask(
          r.dir,
          'check the last commit and get the project ready',
          [
            { bash: 'git log -1 --stat --format=%s' },
            ...(needsInstall ? [{ bash: 'npm install --no-audit --no-fund' }] : []),
            { bash: 'git commit -q --allow-empty -m ready' },
          ],
          'Ready.',
          at,
        );
      commit(
        'package.json',
        `${JSON.stringify({ name: 'fixture', version: '1.0.1', private: true })}\n`,
        'chore: bump',
      );
      const e1 = run(true, 1_000_000);
      git(r.dir, 'checkout', '-q', '--', '.');
      git(r.dir, 'clean', '-qfd');
      commit('index.js', 'export const x = 3;\n', 'feat: x');
      const e2 = run(false, 2_000_000);
      const c = compileCluster([e1, e2]);
      if (!c.ok) throw new Error(c.reason);
      expect(c.source).toContain("if (gitLog.stdout.includes('package.json')) {");
      const v = await verifyAll({
        candidate: await load(c.source),
        episodes: await Promise.all(
          c.episodes.map(async (e) => ({
            reference: await load(e.literalSource),
            params: e.params,
            cassette: e.cassette,
            root: e.episode.repo.root,
            head: e.episode.repo.head,
          })),
        ),
      });
      expect(v.summary, v.mismatches.join('\n')).toMatch(/^verified 2\/2 episodes/);
    } finally {
      r.cleanup();
    }
  }, 120_000);

  it('a script that only fits one run is not called general', async () => {
    const r = fixtureRepo();
    try {
      const e1 = recordTask(
        r.dir,
        'tag v3.0.0 and push it',
        [{ bash: 'git tag v3.0.0' }, { bash: 'git push origin v3.0.0' }],
        'Done.',
        1_000_000,
      );
      const e2 = recordTask(
        r.dir,
        'tag v3.1.0 and push it',
        [{ bash: 'git tag v3.1.0' }, { bash: 'git push origin v3.1.0' }],
        'Done.',
        2_000_000,
      );
      const c = compileCluster([e1, e2]);
      if (!c.ok) throw new Error(c.reason);
      const hardcoded = c.source.replaceAll('${params.tag}', 'v3.1.0');
      const v = await verifyAll({
        candidate: await load(hardcoded),
        episodes: await Promise.all(
          c.episodes.map(async (e) => ({
            reference: await load(e.literalSource),
            params: e.params,
            cassette: e.cassette,
            root: e.episode.repo.root,
            head: e.episode.repo.head,
          })),
        ),
      });
      expect(v.status).toBe('rejected');
      expect(v.verifiedEpisodes).toBe(1);
      expect(v.summary).toMatch(/^rejected 1\/2 episodes/);
    } finally {
      r.cleanup();
    }
  }, 120_000);
});
