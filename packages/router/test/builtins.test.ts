import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ScriptCard } from '../src/card.ts';
import { decide, isQuestion, Router } from '../src/match.ts';
import { extractParams } from '../src/params.ts';
import { HELD_OUT, type Labeled, LIBRARY, QUERIES } from './dataset.ts';

// Cards of the built-in library, as written by the build (test/global-setup.ts runs it).
const LIB = fileURLToPath(new URL('../../plugin/library', import.meta.url));
const BUILTINS: ScriptCard[] = readdirSync(LIB)
  .filter((n) => !n.startsWith('.'))
  .map((n) => JSON.parse(readFileSync(join(LIB, n, 'card.json'), 'utf8')) as ScriptCard);

/** Prompts people type for the built-in chores, and everyday requests that must not run one. */
export const BUILTIN_QUERIES: Labeled[] = [
  // check
  { q: 'run the tests', script: 'check', params: { only: 'tests' } },
  { q: 'run the test suite', script: 'check' },
  { q: 'do all the tests pass', script: 'check', params: { only: 'tests' } },
  { q: 'run lint', script: 'check', params: { only: 'lint' } },
  { q: 'run all the checks before I push', script: 'check' },
  { q: 'make sure the lint and tests pass', script: 'check' },
  // format
  { q: 'format everything', script: 'format' },
  { q: 'fix the lint errors', script: 'format' },
  { q: 'run the formatter on the project', script: 'format' },
  { q: 'auto fix lint problems', script: 'format' },
  // commit
  { q: 'commit', script: 'commit' },
  { q: 'commit my work', script: 'commit' },
  { q: 'commit these changes', script: 'commit' },
  { q: 'commit all my changes', script: 'commit' },
  { q: 'commit and push my changes', script: 'commit', params: { push: true } },
  // pr
  { q: 'open a PR', script: 'pr' },
  { q: 'create a pull request', script: 'pr' },
  { q: 'open a draft pull request', script: 'pr', params: { draft: true } },
  { q: 'write a description for my pull request', script: 'pr' },
  // sync
  { q: 'sync my branch with main', script: 'sync' },
  { q: 'rebase onto main', script: 'sync' },
  { q: 'update this branch with the latest main', script: 'sync' },
  { q: 'merge main into this branch', script: 'sync', params: { strategy: 'merge' } },
  // clean-branches
  { q: 'delete old merged branches', script: 'clean-branches' },
  { q: 'clean up my local branches', script: 'clean-branches' },
  { q: 'prune branches that are already merged', script: 'clean-branches' },
  // standup
  { q: 'what did I do yesterday', script: 'standup' },
  { q: 'what did I work on this week', script: 'standup', params: { period: 'week' } },
  { q: 'write my standup update', script: 'standup' },
  { q: 'summarize what I did today', script: 'standup', params: { period: 'today' } },
  // changelog
  { q: 'update the changelog', script: 'changelog' },
  { q: 'add the new commits to the changelog', script: 'changelog' },
  { q: 'write changelog entries', script: 'changelog' },
  // release
  { q: 'cut a release', script: 'release' },
  { q: 'release a new minor version', script: 'release', params: { bump: 'minor' } },
  { q: 'do a patch release', script: 'release', params: { bump: 'patch' } },
  { q: 'make a new release and tag it', script: 'release' },
  // ci-failure
  { q: 'why did CI fail', script: 'ci-failure' },
  { q: 'why is CI red', script: 'ci-failure' },
  { q: 'show me the errors from the failed CI run', script: 'ci-failure' },
  { q: 'what broke in github actions', script: 'ci-failure' },
  // rename-symbol
  {
    q: 'rename fooBar to bazQux everywhere',
    script: 'rename-symbol',
    params: { from: 'fooBar', to: 'bazQux' },
  },
  {
    q: 'rename getUser to fetchUser across the codebase',
    script: 'rename-symbol',
    params: { from: 'getUser', to: 'fetchUser' },
  },
  // env-check
  { q: 'check my env vars', script: 'env-check' },
  { q: 'are any environment variables missing', script: 'env-check' },
  { q: 'which env variables does this project need', script: 'env-check' },
  // log-summary
  { q: 'summarize logs/app.log', script: 'log-summary', params: { file: 'logs/app.log' } },
  { q: 'what errors are in server.log', script: 'log-summary', params: { file: 'server.log' } },
  { q: 'analyze the log file worker.log', script: 'log-summary', params: { file: 'worker.log' } },
  // csv-profile
  { q: 'profile sales.csv', script: 'csv-profile', params: { file: 'sales.csv' } },
  {
    q: 'what columns are in data/users.csv',
    script: 'csv-profile',
    params: { file: 'data/users.csv' },
  },
  {
    q: 'check the data quality of orders.csv',
    script: 'csv-profile',
    params: { file: 'orders.csv' },
  },
  // dedupe-files
  { q: 'find duplicate files', script: 'dedupe-files' },
  { q: 'find duplicate photos', script: 'dedupe-files' },
  { q: 'look for duplicate files in this folder', script: 'dedupe-files' },
  // organize
  { q: 'organize my downloads folder', script: 'organize' },
  { q: 'sort the files in this folder by type', script: 'organize', params: { by: 'type' } },
  { q: 'tidy up this folder', script: 'organize' },
  // context
  { q: 'snapshot this project for Claude', script: 'context' },
  { q: 'give Claude the project context', script: 'context' },
  { q: 'update the project context', script: 'context' },
  // repo-map
  { q: 'make a repo map', script: 'repo-map' },
  { q: 'map this codebase', script: 'repo-map' },
  { q: 'map the code under src/api', script: 'repo-map', params: { focus: 'src/api' } },
  // catch-up
  { q: 'catch me up on this repo', script: 'catch-up' },
  { q: 'what changed since I was away', script: 'catch-up' },
  { q: 'what changed since v1.2.0', script: 'catch-up' },
  // affected-tests
  { q: 'run the tests affected by my changes', script: 'affected-tests' },
  { q: 'test only what I changed', script: 'affected-tests' },
  { q: 'list the tests my changes affect', script: 'affected-tests', params: { mode: 'list' } },
  // Everyday requests: none of these may run a built-in.
  { q: 'how do I undo my last commit', script: null },
  { q: 'explain what git rebase does', script: null },
  { q: 'why is this test flaky', script: null },
  { q: 'write a test for the parser', script: null },
  { q: 'fix the bug in the login form', script: null },
  { q: 'add a release date field to the model', script: null },
  { q: 'what does the changelog say about version 2', script: null },
  { q: 'format this json for me', script: null },
  { q: 'check the docs for the useEffect hook', script: null },
  { q: 'rename this variable to something clearer', script: null },
  { q: 'organize the imports in this file', script: null },
  { q: 'summarize this article', script: null },
  { q: 'sync the database schema with the models', script: null },
  { q: 'what is a pull request', script: null },
  { q: 'review my pull request', script: null },
  { q: 'refactor the commit service', script: null },
  { q: 'add logging to the payment service', script: null },
  { q: 'parse the csv in the upload handler', script: null },
  { q: 'clean up this function', script: null },
  { q: 'set up eslint for the project', script: null },
  { q: 'update the README', script: null },
  { q: 'create a new branch called feature/search', script: null },
  { q: 'release the database lock when the job ends', script: null },
  { q: 'commit to a design for the cache', script: null },
  { q: 'check whether the user is an admin before saving', script: null },
  { q: 'add more context to this error message', script: null },
  { q: 'map the users to their roles', script: null },
  { q: 'what changed in this function', script: null },
  { q: 'write tests for the changes in the parser', script: null },
  { q: 'catch the exception in the upload handler', script: null },
];

/**
 * Written after the examples and thresholds above were settled, and not used to tune them:
 * measures how the built-ins generalize to phrasing nobody fitted them to.
 */
export const BUILTIN_HELD_OUT: Labeled[] = [
  { q: 'can you run the unit tests', script: 'check' },
  { q: 'run every check we have', script: 'check' },
  { q: 'lint the project', script: 'check' },
  { q: 'prettify the code', script: 'format' },
  { q: 'apply the autoformatter', script: 'format' },
  { q: 'commit everything with a good message', script: 'commit' },
  { q: 'save my work as a commit', script: 'commit' },
  { q: 'open a pull request for my branch', script: 'pr' },
  { q: 'raise a PR', script: 'pr' },
  { q: 'rebase my branch on the latest main', script: 'sync' },
  { q: 'catch up with main', script: 'sync' },
  { q: 'remove branches that are merged already', script: 'clean-branches' },
  { q: 'what have I done since friday', script: 'standup' },
  { q: 'give me my standup notes', script: 'standup' },
  { q: 'refresh the changelog', script: 'changelog' },
  { q: 'ship a new version', script: 'release' },
  { q: 'publish a patch release', script: 'release', params: { bump: 'patch' } },
  { q: 'why are the github actions failing', script: 'ci-failure' },
  { q: 'what made the pipeline fail', script: 'ci-failure' },
  {
    q: 'rename OrderItem to LineItem across the repo',
    script: 'rename-symbol',
    params: { from: 'OrderItem', to: 'LineItem' },
  },
  { q: 'are my environment variables set up right', script: 'env-check' },
  {
    q: 'summarize the errors in logs/worker.log',
    script: 'log-summary',
    params: { file: 'logs/worker.log' },
  },
  {
    q: 'describe the dataset in customers.csv',
    script: 'csv-profile',
    params: { file: 'customers.csv' },
  },
  { q: 'are there any duplicate files here', script: 'dedupe-files' },
  { q: 'clean up my downloads folder', script: 'organize' },
  { q: 'what is this project and how do I run it', script: 'context' },
  { q: 'which files matter most in this repo', script: 'repo-map' },
  { q: 'what did the team merge this week', script: 'catch-up' },
  { q: 'which tests cover what I changed', script: 'affected-tests' },
  { q: 'give me an overview of the codebase structure', script: 'repo-map' },
  { q: "what's new on main since friday", script: 'catch-up' },
  // must not run anything
  { q: 'what is semantic versioning', script: null },
  { q: 'how do I write a good commit message', script: null },
  { q: 'add a test for the checkout flow', script: null },
  { q: 'make the release button blue', script: null },
  { q: 'why does the sync job time out', script: null },
  { q: 'organize the code into smaller modules', script: null },
  { q: 'log the request body in the api handler', script: null },
  { q: 'rename this file', script: null },
  { q: 'commit to the repo pattern for data access', script: null },
  { q: 'profile the slow endpoint', script: null },
  { q: 'what context does this hook run in', script: null },
  { q: 'map over the list and double each number', script: null },
  { q: 'which tests are flaky', script: null },
];

function score(router: Router, set: Labeled[]) {
  const wrong: string[] = [];
  const missed: string[] = [];
  let ran = 0;
  let positives = 0;
  const paramsWrong: string[] = [];
  // The CLI offers a clear leader for a one-word yes (fit >= 0.5, 0.25 ahead, nothing missing).
  let suggestedRight = 0;
  const suggestedWrong: string[] = [];
  for (const l of set) {
    const d = decide(router, l.q, extractParams);
    if (l.script) positives++;
    if (d.kind === 'run') {
      if (d.card.name !== l.script) wrong.push(`${l.q} → ${d.card.name}`);
      else {
        ran++;
        if (l.params) {
          const got = extractParams(d.rest, d.card).params;
          for (const [k, v] of Object.entries(l.params))
            if (got[k] !== v) paramsWrong.push(`${l.q}: ${k}=${String(got[k])}, want ${String(v)}`);
        }
      }
    } else {
      if (d.kind === 'ask') {
        const [a, b] = d.candidates;
        if (
          a &&
          !isQuestion(l.q) &&
          a.fit >= 0.5 &&
          (!b || a.fit - b.fit >= 0.25) &&
          extractParams(l.q, a.card).missing.length === 0
        ) {
          if (a.card.name === l.script) suggestedRight++;
          else suggestedWrong.push(`${l.q} → ${a.card.name}`);
        }
      }
      if (l.script) {
        const listed = d.kind === 'ask' && d.candidates.some((c) => c.card.name === l.script);
        if (!listed) missed.push(`${l.q} (${d.kind})`);
      }
    }
  }
  return { wrong, missed, ran, positives, paramsWrong, suggestedRight, suggestedWrong };
}

describe('built-in scripts in the router', () => {
  it('ships one card per built-in, each with examples', () => {
    expect(BUILTINS).toHaveLength(20);
    for (const c of BUILTINS) {
      expect(c.scope).toBe('builtin');
      expect(c.examples.length, c.name).toBeGreaterThanOrEqual(3);
    }
  });

  it('with no scripts of your own: runs the right built-in and never a wrong one', () => {
    const s = score(new Router(BUILTINS), BUILTIN_QUERIES);
    expect(s.wrong).toEqual([]);
    expect(s.paramsWrong).toEqual([]);
    // Everything not run is offered with the right script among the choices.
    expect(s.missed).toEqual([]);
    console.log(
      `built-ins alone: ran ${s.ran} of ${s.positives} (${((100 * s.ran) / s.positives).toFixed(0)}%), offered for a yes ${s.suggestedRight}, wrong ${s.wrong.length}, wrong offers ${s.suggestedWrong.join('; ')}`,
    );
    expect(s.ran / s.positives).toBeGreaterThanOrEqual(0.75);
  });

  it('never runs the wrong built-in on prompts it was not tuned on', () => {
    const s = score(new Router(BUILTINS), BUILTIN_HELD_OUT);
    console.log(
      `built-ins held out: ran ${s.ran} of ${s.positives} (${((100 * s.ran) / s.positives).toFixed(0)}%), offered for a yes ${s.suggestedRight}, wrong ${s.wrong.length}, wrong offers ${s.suggestedWrong.length} ${s.suggestedWrong.join('; ')}, not offered ${s.missed.length}`,
    );
    expect(s.wrong).toEqual([]);
  });

  it('next to a user library: the earlier labeled prompts still route exactly as before', () => {
    const own = new Set(LIBRARY.map((c) => c.name));
    const router = new Router([...LIBRARY, ...BUILTINS.filter((b) => !own.has(b.name))]);
    // Two requests that had no script in that library now have a built-in that does them.
    const now: Record<string, string> = {
      'run the tests': 'check',
      'rename the variable foo to bar everywhere': 'rename-symbol',
    };
    const s = score(
      router,
      [...QUERIES, ...HELD_OUT].map((l) => (l.q in now ? { ...l, script: now[l.q]! } : l)),
    );
    expect(s.wrong).toEqual([]);
    expect(s.missed).toEqual([]);
  });

  it('prefers the user’s own script when both fit', () => {
    const own = new Set(LIBRARY.map((c) => c.name));
    const router = new Router([...LIBRARY, ...BUILTINS.filter((b) => !own.has(b.name))]);
    const pick = (q: string) => {
      const d = decide(router, q, extractParams);
      return d.kind === 'run' ? d.card.name : d.kind;
    };
    expect(pick('bump the minor version')).toBe('bump-version-npm');
    expect(pick('format and lint the code')).toBe('format-lint');
    expect(pick('cut a release')).toBe('release');
    expect(pick('why did CI fail')).toBe('ci-failure');
  });

  it('treats a built-in name as the name only when the rest is parameters', () => {
    const router = new Router(BUILTINS);
    expect(router.route('release minor')).toMatchObject({ kind: 'run', exact: true });
    expect(router.route('check')).toMatchObject({ kind: 'run', exact: true });
    expect(router.route('format this json for me').kind).not.toBe('run');
    expect(router.route('commit to a design for the cache').kind).not.toBe('run');
  });
});
