import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Episode } from '@reflex/core/ir';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { findRepeats, sameRequest } from '../src/cluster.ts';
import { stripCdToRoot } from '../src/normalize.ts';
import { compileCluster, promptValueFor, refreshCaseParams } from '../src/unify.ts';

/**
 * The 24 runs the live eval recorded on Windows (fixtures/live-eval/README.md). Real runs of the
 * same task take different steps, which the offline stand-in agent never did, so these guard the
 * fixes for what the first live eval exposed: only 1 of 6 compiled tasks right on held-out.
 */
const DIR = join(import.meta.dirname, 'fixtures', 'live-eval');
const TASKS = [
  ...new Set(readdirSync(DIR).flatMap((f) => (f.endsWith('.json') ? [f.slice(0, -7)] : []))),
].sort();
/**
 * Tasks that are mostly judgment; refusing them is correct. `fix-failing-test` fixes a different
 * bug each run: a script that replays one fix would be wrong for the next bug.
 */
const JUDGMENT = new Set(['fix-failing-test']);

/** A fixture run as stored by the eval: shell commands still start with `cd "<repo>" &&`. */
function load(task: string, i: number): Episode {
  return JSON.parse(readFileSync(join(DIR, `${task}-${i}.json`), 'utf8')) as Episode;
}
const pair = (task: string): Episode[] => [load(task, 0), load(task, 1)];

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

describe('live eval runs', () => {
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

      it('compiles, with every run as a case under the current parameter names', () => {
        const result = compileCluster(pair(task));
        if (!result.ok) throw new Error(result.reason);
        expect(result.episodes).toHaveLength(2);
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

  it('takes only what changed between the runs as parameters', () => {
    const docs = compileCluster(pair('docs-version'));
    if (!docs.ok) throw new Error(docs.reason);
    const values = docs.episodes.map((e) => Object.values(e.params).map(String)).sort();
    expect(values).toEqual([['1.5.0'], ['1.6.0']]);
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
  it('keeps a cd anywhere else', () => {
    expect(stripCdToRoot('cd src && ls', [root])).toBe('cd src && ls');
    expect(stripCdToRoot('git status && cd C:\\Users\\dev\\repo', [root])).toBe(
      'git status && cd C:\\Users\\dev\\repo',
    );
  });
});
