import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findRepeats } from '@reflex/compiler/cluster';
import { compileCluster } from '@reflex/compiler/unify';
import { type DefinedReflex, isDefinedReflex } from '@reflex/runtime';
import { findPowerShell } from '@reflex/runtime/shell';
import { describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';
import { verifyAll } from '../src/verify.ts';
import { type RecordedStep, recordTask } from './record.ts';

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

  // Both pairs are what Claude Code did on Windows on 2026-12-22 for this request (the second one
  // with its PowerShell steps written as Bash).
  const bump = (v: string) =>
    `bump the version to ${v}, add a "## ${v}" changelog heading, commit and tag it`;
  // What Claude writes for the sed at hand: macOS needs a suffix after `-i`, and has no `0,/re/`
  // and no `\n` in the new text.
  const sedFiles = (from: string, to: string) =>
    process.platform === 'darwin'
      ? `sed -i '' 's/"version": "${from}"/"version": "${to}"/' package.json && sed -i '' 's/^## ${from}$/## ${to}\\\n\\\n## ${from}/' CHANGELOG.md`
      : `sed -i 's/"version": "${from}"/"version": "${to}"/' package.json && sed -i '0,/^## ${from}$/s//## ${to}\\n\\n## ${from}/' CHANGELOG.md`;
  const sedBump = (from: string, to: string) =>
    `${sedFiles(from, to)} && git diff && git add package.json CHANGELOG.md && git commit -qm "chore: release ${to}" && git tag v${to} && git log --oneline --decorate -3`;
  const firstRuns: Record<string, RecordedStep[]> = {
    'sed after a cat': [
      {
        bash: "cat package.json CHANGELOG.md && git log --format='%s%n%b' -3 && git tag -n v1.3.0",
      },
      { bash: sedBump('1.3.0', '1.4.0') },
    ],
    'sed after a search for the old version': [
      {
        bash: 'ls -a && git tag && grep -rn "1\\.3\\.0" --exclude-dir=.git . ; head -20 CHANGELOG.md',
      },
      { bash: sedBump('1.3.0', '1.4.0') },
    ],
    'edits after looking at the tag': [
      { bash: 'ls -A; git tag' },
      {
        bash: 'git log --oneline v1.3.0..HEAD; git show v1.3.0 --stat --format="%H %s"; git cat-file -t v1.3.0',
      },
      { read: 'package.json' },
      { read: 'CHANGELOG.md' },
      { edit: 'package.json', old: '"version": "1.3.0"', new: '"version": "1.4.0"' },
      { edit: 'CHANGELOG.md', old: '# Changelog\n', new: '# Changelog\n\n## 1.4.0\n' },
      {
        bash: 'git add package.json CHANGELOG.md && git commit -qm "chore: release 1.4.0" && git tag v1.4.0 && git log --oneline --decorate -3; git status --short',
      },
    ],
  };
  const psCommit = (v: string, n: number) =>
    `git add package.json CHANGELOG.md; git commit -m "chore: release ${v}"; if ($?) { git tag -a v${v} -m "v${v}"; git log --oneline -n ${n}; git tag }`;
  const editsTo = (from: string, to: string): RecordedStep[] => [
    { edit: 'package.json', old: `"version": "${from}"`, new: `"version": "${to}"` },
    {
      edit: 'CHANGELOG.md',
      old: `# Changelog\n\n## ${from}`,
      new: `# Changelog\n\n## ${to}\n\n## ${from}`,
    },
  ];
  if (findPowerShell()) {
    // `Select-String -Path *` cannot open the folders it is given; the error is silenced.
    firstRuns['PowerShell with a silenced error'] = [
      {
        powershell:
          'Get-ChildItem -Force | Select-Object Name; git tag; Select-String -Path * -Pattern "version" -SimpleMatch -ErrorAction SilentlyContinue | Select-Object -First 20',
      },
      { read: 'package.json' },
      { read: 'CHANGELOG.md' },
      ...editsTo('1.3.0', '1.4.0'),
      { powershell: `git cat-file -t v1.3.0; ${psCommit('1.4.0', 2)}` },
    ];
    firstRuns['PowerShell after looking at the tag'] = [
      { powershell: 'Get-ChildItem -Force | Select-Object Name; git tag' },
      {
        powershell:
          'git log --oneline v1.3.0..HEAD; git show v1.3.0 --stat --format="%H %s" | Select-Object -First 5; git cat-file -t v1.3.0',
      },
      { read: 'package.json' },
      { read: 'CHANGELOG.md' },
      { edit: 'package.json', old: '"version": "1.3.0"', new: '"version": "1.4.0"' },
      { edit: 'CHANGELOG.md', old: '# Changelog\n', new: '# Changelog\n\n## 1.4.0\n' },
      {
        powershell:
          'git add package.json CHANGELOG.md; if ($?) { git commit -m "chore: release 1.4.0" }; if ($?) { git tag v1.4.0 }; git log --oneline --decorate -3; git status --short',
      },
    ];
  }
  const secondRuns: Record<string, RecordedStep[]> = {
    'straight to sed': [{ bash: `git status --short && ${sedBump('1.4.0', '1.5.0')}` }],
    'a search, then sed': [
      {
        bash: 'ls -a && git tag && git show --stat HEAD && grep -rn "1\\.4\\.0" --exclude-dir=.git . ; head -20 CHANGELOG.md',
      },
      {
        bash: "git show HEAD && git cat-file -t v1.4.0 && git for-each-ref refs/tags --format='%(refname:short) %(objecttype) %(contents:subject)'",
      },
      { bash: sedBump('1.4.0', '1.5.0') },
    ],
  };
  if (findPowerShell())
    secondRuns['edits and a PowerShell commit'] = [
      ...editsTo('1.4.0', '1.5.0'),
      { powershell: psCommit('1.5.0', 3), description: 'Commit version bump and tag v1.5.0' },
    ];
  for (const [first, a] of Object.entries(firstRuns))
    for (const [second, b] of Object.entries(secondRuns))
      it(`version bump: ${first}, then ${second}`, async () => {
        const r = fixtureRepo();
        try {
          writeFileSync(
            join(r.dir, 'package.json'),
            '{\n  "name": "acme-api",\n  "version": "1.3.0",\n  "private": true\n}\n',
          );
          writeFileSync(
            join(r.dir, 'CHANGELOG.md'),
            '# Changelog\n\n## 1.3.0\n\n- Add the health check.\n',
          );
          mkdirSync(join(r.dir, 'src'), { recursive: true });
          writeFileSync(join(r.dir, 'src', 'index.js'), 'export const hello = 1;\n');
          git(r.dir, 'add', '-A');
          git(r.dir, 'commit', '-q', '-m', 'chore: first commit');
          git(r.dir, 'tag', 'v1.3.0');
          const e1 = recordTask(r.dir, bump('1.4.0'), a, 'Done.', 1_000_000);
          const e2 = recordTask(r.dir, bump('1.5.0'), b, 'Done.', 2_000_000);
          const [cluster] = findRepeats([e1, e2]);
          const c = compileCluster(cluster!.episodes);
          if (!c.ok) throw new Error(c.reason);
          const said: string[] = [];
          for (const cand of [c, ...(c.alternatives ?? [])]) {
            const v = await verifyAll({
              candidate: await load(cand.source),
              episodes: await Promise.all(
                cand.episodes.map(async (e) => ({
                  reference: await load(e.literalSource),
                  params: e.params,
                  cassette: e.cassette,
                  root: e.episode.repo.root,
                  head: e.episode.repo.head,
                  ...(e.compare ? { compare: e.compare } : {}),
                })),
              ),
            });
            said.push(v.summary, ...v.mismatches, cand.source);
            if (v.status === 'verified') {
              expect(Object.keys(cand.episodes[0]!.params)).toHaveLength(1);
              expect(cand.source).not.toMatch(/(?:old: .*|sed .*|tag .*|step\('.*)1\.[34]\.0/);
              // Step names are for every run, not for the version of the recorded one.
              expect(cand.source).not.toMatch(/step\('[^']*1\.[345]\.0/);
              return;
            }
          }
          throw new Error(said.join('\n'));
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
