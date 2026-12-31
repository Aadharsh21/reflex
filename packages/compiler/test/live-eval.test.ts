import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Episode } from '@reflex/core/ir';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { findRepeats, sameRequest } from '../src/cluster.ts';
import { stripCdToRoot } from '../src/normalize.ts';
import { compileCluster, promptValueFor, refreshCaseParams } from '../src/unify.ts';

/**
 * The runs each live eval recorded on Windows (the README in each fixtures/live-eval folder), re-ingested from
 * their raw journals with the current code. Real runs of the same task take different steps,
 * which the offline stand-in agent never did, so these guard the fixes for what the live evals
 * exposed.
 */
const FIXTURES = join(import.meta.dirname, 'fixtures');
const SETS = readdirSync(FIXTURES)
  .filter((d) => d.startsWith('live-eval'))
  .sort();
const tasksOf = (set: string) =>
  [
    ...new Set(
      readdirSync(join(FIXTURES, set)).flatMap((f) =>
        f.endsWith('.json') ? [f.slice(0, -7)] : [],
      ),
    ),
  ].sort();
/**
 * Tasks that are mostly judgment; refusing them is correct. `fix-failing-test` fixes a different
 * bug each run: a script that replays one fix would be wrong for the next bug.
 */
const JUDGMENT = new Set(['fix-failing-test']);

function load(set: string, task: string, i: number): Episode {
  return JSON.parse(readFileSync(join(FIXTURES, set, `${task}-${i}.json`), 'utf8')) as Episode;
}

/** Names the generated script uses without declaring them (the "path3 is not defined" bug). */
function undeclared(source: string): string[] {
  const file = 'script.ts';
  const host = ts.createCompilerHost({ noEmit: true });
  const read = host.getSourceFile;
  host.getSourceFile = (name, lang) =>
    name === file ? ts.createSourceFile(file, source, lang, true) : read(name, lang);
  const program = ts.createProgram([file], { noEmit: true, types: [] }, host);
  return program
    .getSemanticDiagnostics()
    .filter((d) => d.code === 2304 || d.code === 2552)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '));
}

describe.each(SETS)('live eval runs in %s', (set) => {
  const TASKS = tasksOf(set);
  const pair = (task: string): Episode[] => [load(set, task, 0), load(set, task, 1)];

  it('has both runs of all 12 tasks', () => {
    expect(TASKS).toHaveLength(12);
  });

  for (const task of TASKS) {
    if (JUDGMENT.has(task)) continue;
    describe(task, () => {
      it('the two runs are found as one repeat', () => {
        const clusters = findRepeats(pair(task));
        expect(clusters).toHaveLength(1);
        expect(clusters[0]!.episodes).toHaveLength(2);
      });

      it('compiles with no AI holes, every run a case under the current parameter names', () => {
        const result = compileCluster(pair(task));
        if (!result.ok) throw new Error(result.reason);
        expect(result.episodes).toHaveLength(2);
        expect(result.plan.bindings.filter((b) => b.kind === 'judgment')).toEqual([]);
        const params = result.plan.bindings.filter((b) => b.kind === 'param');
        // Rename every parameter, as the naming step does, then re-key the cases.
        for (const b of params) b.name = `${b.name}Renamed`;
        refreshCaseParams(result);
        for (const e of result.episodes)
          for (const b of params) expect(e.params).toHaveProperty(b.name);
        for (const cand of [result, ...(result.alternatives ?? [])])
          expect(undeclared(cand.source)).toEqual([]);
      });
    });
  }

  it('refuses the judgment-heavy tasks instead of saving a replay', () => {
    for (const task of JUDGMENT) expect(compileCluster(pair(task)).ok).toBe(false);
  });

  it('takes only what changed between the runs as parameters, and reads the old version', () => {
    const docs = compileCluster(pair('docs-version'));
    if (!docs.ok) throw new Error(docs.reason);
    // Some candidate has the version as its one parameter and no recorded old version.
    const fits = [docs, ...(docs.alternatives ?? [])].filter(
      (c) =>
        JSON.stringify(c.episodes.map((e) => Object.values(e.params).map(String)).sort()) ===
        JSON.stringify([['1.5.0'], ['1.6.0']]),
    );
    expect(fits.length).toBeGreaterThan(0);
    expect(fits.some((c) => !/1\\?\.4\\?\.0/.test(c.source))).toBe(true);
  });

  it("leaves Claude's co-author line out of commit messages", () => {
    const release = compileCluster(pair('release-version'));
    if (!release.ok) throw new Error(release.reason);
    for (const c of [release, ...(release.alternatives ?? [])]) {
      expect(c.source).toContain('git commit');
      for (const text of [c.source, ...c.episodes.map((e) => e.literalSource)])
        expect(text).not.toMatch(/co-authored-by/i);
    }
  });

  it("keeps words every run wrote itself literal instead of reading them from one run's files", () => {
    if (!tasksOf(set).includes('sql-migration')) return;
    const sql = compileCluster(pair('sql-migration'));
    if (!sql.ok) throw new Error(sql.reason);
    // Only one run had 0002_add_email.sql to read; the other wrote `ADD COLUMN` on its own.
    for (const c of [sql, ...(sql.alternatives ?? [])]) {
      expect(c.source).not.toContain("fs.read('migrations/0002_add_email.sql')");
      expect(c.source).toContain('ADD COLUMN');
    }
  });

  it("keeps file names every run used instead of finding them by one run's search result", () => {
    // Sixth live eval: one run used sed in src/, the other a PowerShell loop. Both named the same
    // three files, and each draft read some of them from text around the other function's name.
    if (set !== 'live-eval-6') return;
    const rename = compileCluster(pair('rename-function'));
    if (!rename.ok) throw new Error(rename.reason);
    const all = [rename, ...(rename.alternatives ?? [])];
    expect(all).toHaveLength(2);
    for (const c of all) {
      expect(c.plan.bindings.map((b) => b.kind)).toEqual(['param', 'param']);
      for (const file of ['api.js', 'cli.js', 'users.js']) expect(c.source).toContain(file);
    }
  });
});

describe('sameRequest', () => {
  it('matches prompts where only the values differ', () => {
    expect(
      sameRequest(
        'update the acme-cli version in README.md and docs/install.md to 1.5.0',
        'update the acme-cli version in README.md and docs/install.md to 1.6.0',
      ),
    ).toBe(true);
  });
  it('rejects different requests and short prompts', () => {
    expect(sameRequest('fix the bug', 'fix the tests')).toBe(false);
    expect(
      sameRequest('rename the function foo to bar in src', 'write a changelog for the release'),
    ).toBe(false);
    expect(sameRequest('add a line to the file', 'add a line to the file now')).toBe(false);
  });
});

describe('promptValueFor', () => {
  const a = 'bump the version in package.json to 1.2.0 and tag it';
  const b = 'bump the version in package.json to 1.3.0 and tag it';
  it('maps a value through the word that changed', () => {
    expect(promptValueFor('1.2.0', a, b)).toBe('1.3.0');
  });
  it('keeps a prefix or suffix inside the word', () => {
    expect(promptValueFor('v1.2.0', 'tag v1.2.0 now please ok', 'tag v1.3.0 now please ok')).toBe(
      'v1.3.0',
    );
  });
  it('keeps a value that appears unchanged in the other prompt', () => {
    expect(promptValueFor('package.json', a, b)).toBe('package.json');
  });
  it('gives up when the prompts do not line up', () => {
    expect(promptValueFor('1.2.0', a, 'do something else entirely')).toBeNull();
  });
});

describe('stripCdToRoot', () => {
  const root = 'C:\\Users\\dev\\repo';
  it('drops a leading cd into the repo', () => {
    expect(stripCdToRoot('cd "C:\\Users\\dev\\repo" && git status', [root])).toBe('git status');
    expect(stripCdToRoot('cd /c/Users/dev/repo; ls', [root])).toBe('ls');
    expect(stripCdToRoot('Set-Location C:\\Users\\dev\\repo; Get-ChildItem', [root])).toBe(
      'Get-ChildItem',
    );
  });
  it('drops a cd into the repo spelled through a symlink (macOS /var is /private/var)', () => {
    expect(stripCdToRoot('cd "/var/folders/x/repo" && ls', ['/private/var/folders/x/repo'])).toBe(
      'ls',
    );
  });
  it('keeps a cd into a subfolder, even when the hook reports that subfolder as its cwd', async () => {
    // Regression (fourth live eval, Windows): `cd src && sed ... api.js` lost its `cd src`. The
    // hook's cwd is the shell's folder after the command (repo/src), and a relative `src` was
    // resolved against the process's own folder, so the cd looked like a cd to a "root".
    const { normalizeToolCall } = await import('../src/normalize.ts');
    const repo = mkdtempSync(join(tmpdir(), 'reflex-cd-'));
    try {
      mkdirSync(join(repo, 'src'));
      const sub = join(repo, 'src');
      const line = (command: string) =>
        normalizeToolCall(
          {
            v: 1,
            ts: 1,
            event: 'post-tool-use',
            session: 's',
            cwd: sub,
            data: { tool: 'Bash', input: { command }, response: { stdout: '' } },
          },
          repo,
          0,
        )!.args.command;
      expect(line(`cd "${sub}" && sed -i s/a/b/ x.js`)).toBe('cd "src" && sed -i s/a/b/ x.js');
      expect(line(`cd "${repo}" && ls`)).toBe('ls');
      // A relative folder is never the repo root, wherever this process runs.
      expect(stripCdToRoot('cd packages && ls', [join(process.cwd(), 'packages')])).toBe(
        'cd packages && ls',
      );
      expect(stripCdToRoot('cd . && ls', [root])).toBe('ls');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
  it('spells a cd into a subfolder from the repo (live runs of 2026-12-31)', () => {
    const cd = (c: string) => stripCdToRoot(c, [root]);
    expect(cd('cd /c/Users/dev/repo/src/locales && head en.json')).toBe(
      'cd src/locales && head en.json',
    );
    expect(cd('cd "C:\\Users\\dev\\repo\\My docs" && ls')).toBe('cd "My docs" && ls');
    expect(cd('Set-Location c:\\users\\dev\\repo\\Src; ls')).toBe('Set-Location Src; ls');
    // A sibling whose name starts the same, and a path that leaves the repo again.
    for (const c of ['cd /c/Users/dev/repo-old/src && ls', 'cd /c/Users/dev/repo/../x && ls'])
      expect(cd(c)).toBe(c);
  });
  it('keeps a cd anywhere else', () => {
    expect(stripCdToRoot('cd src && ls', [root])).toBe('cd src && ls');
    expect(stripCdToRoot('git status && cd C:\\Users\\dev\\repo', [root])).toBe(
      'git status && cd C:\\Users\\dev\\repo',
    );
  });
});
