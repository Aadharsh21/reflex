import { describe, expect, it } from 'vitest';
import { isFollowUp, overlap, segment } from '../src/segment.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

/**
 * Labeled sessions: each entry is a prompt and whether it starts a new task (N) or continues
 * the current one (C). The first prompt always starts a task. Written to look like real use,
 * hard cases included.
 */
type Label = 'N' | 'C';
const LABELED: [string, Label][][] = [
  [
    ['bump the patch version and tag it', 'N'],
    ['also push the tag', 'C'],
    ['write a weekly report from git log', 'N'],
  ],
  [
    ['fix the failing test in auth.test.ts', 'N'],
    ['that still fails', 'C'],
    ['try mocking the clock instead', 'C'],
    ['now update the README install section', 'N'],
  ],
  [
    ['add a /health route with a test', 'N'],
    ['make it return the version too', 'C'],
    ['thanks', 'C'],
  ],
  [
    ['rename getUser to fetchUser across the repo', 'N'],
    ['also in the docs folder', 'C'],
    ['run the tests', 'N'],
  ],
  [
    ['scaffold a Button component with a test', 'N'],
    ['use vitest instead of jest', 'C'],
    ['scaffold a Card component with a test', 'N'],
  ],
  [
    ['generate a changelog entry from commits since the last tag', 'N'],
    ['group them by type', 'C'],
    ['ok commit it', 'C'],
  ],
  [
    ['upgrade react to 19 and fix what breaks', 'N'],
    ['the build fails on the types', 'N'],
    ['fix it', 'C'],
  ],
  [
    ['lint fix the whole repo', 'N'],
    ['and format it with prettier', 'C'],
    ['what does the deploy script do?', 'N'],
  ],
  [
    ['migrate config key apiUrl to api.baseUrl', 'N'],
    ['do the same for timeout', 'C'],
    ['great, open a PR', 'C'],
  ],
  [
    ['sync the docs with the CLI help output', 'N'],
    ['actually only the commands page', 'C'],
    ['bump the minor version', 'N'],
  ],
  [
    ['write a weekly git report for last week', 'N'],
    ['write the weekly git report for last week again', 'C'],
  ],
  [
    ['set up a GitHub Actions CI workflow', 'N'],
    ['add windows to the matrix', 'N'],
    ['and macos', 'C'],
  ],
  [
    ['add input validation to the signup form', 'N'],
    ['no, use zod for it', 'C'],
    ['clean up unused imports in src', 'N'],
  ],
  [
    ['release a patch version', 'N'],
    ['patch', 'C'],
    ['now write release notes', 'C'],
  ],
  [
    ['find where the session timeout is configured', 'N'],
    ['change it to 30 minutes', 'C'],
    ['revert that', 'C'],
  ],
  [
    ['create a migration that adds a users.last_login column', 'N'],
    ['run it against the dev database', 'C'],
    ['explain the difference between hooks and plugins', 'N'],
  ],
  [
    ['update all dependencies', 'N'],
    ['keep going', 'C'],
    ['why did the lockfile change so much?', 'C'],
  ],
  [
    ['add dark mode to the settings page', 'N'],
    ['make the toggle animate', 'C'],
    ['write unit tests for the date utils', 'N'],
  ],
  [
    ['delete merged local branches', 'N'],
    ['delete merged local branches except main and dev', 'C'],
    ['show me the git log graph', 'N'],
  ],
  [
    ['convert utils.js to TypeScript', 'N'],
    ['and the tests too', 'C'],
    ['convert helpers.js to TypeScript', 'N'],
    ['same for format.js', 'C'],
  ],
];

describe('segmentation', () => {
  it('matches labeled boundaries for at least 90% of prompts', () => {
    let correct = 0;
    let total = 0;
    const misses: string[] = [];
    for (const session of LABELED) {
      const first = session[0]![0];
      let anchor = first;
      for (const [prompt, label] of session.slice(1)) {
        const predicted: Label = isFollowUp(prompt, anchor, 1) ? 'C' : 'N';
        total++;
        if (predicted === label) correct++;
        else misses.push(`${prompt} (expected ${label})`);
        if (label === 'N') anchor = prompt;
      }
    }
    const accuracy = correct / total;
    if (process.env.REFLEX_PRINT_METRICS)
      console.log(
        `segmentation accuracy ${correct}/${total} = ${(accuracy * 100).toFixed(1)}%; misses: ${misses.join('; ')}`,
      );
    expect(LABELED.length).toBe(20);
    expect(accuracy, `misses: ${misses.join('; ')}`).toBeGreaterThanOrEqual(0.9);
  });

  it('builds episodes from a journal', () => {
    const b = new SessionBuilder()
      .start('deadbeef')
      .prompt('bump the patch version')
      .read('package.json', '{"version": "1.2.3"}')
      .bash('npm version patch --no-git-tag-version', 'v1.2.4')
      .stop('Bumped to 1.2.4.')
      .prompt('also commit it')
      .bash('git commit -am "chore: 1.2.4"', '[main abc] chore')
      .stop()
      .prompt('write a weekly report from the git log')
      .bash('git log --since="1 week ago" --oneline', 'abc fix: a\ndef feat: b')
      .stop('Report: fix a, feat b');
    const eps = segment(b.lines, { root: ROOT });
    expect(eps).toHaveLength(2);
    expect(eps[0]!.prompts).toEqual(['bump the patch version', 'also commit it']);
    expect(eps[0]!.actions.map((a) => a.kind)).toEqual(['read', 'shell', 'shell']);
    expect(eps[0]!.repo.head).toBe('deadbeef');
    expect(eps[0]!.outcome).toBe('success');
    expect(eps[1]!.index).toBe(1);
    expect(eps[1]!.finalMessage).toBe('Report: fix a, feat b');
  });

  it('handles tool calls before any prompt and sorts by time', () => {
    const b = new SessionBuilder().bash('ls', 'a').prompt('do x').bash('touch x');
    const lines = [...b.lines].reverse();
    const eps = segment(lines, { root: ROOT });
    expect(eps).toHaveLength(2);
    expect(eps[0]!.prompts).toEqual([]);
    expect(eps[1]!.outcome).toBe('unknown');
  });

  it('reports failed and partial outcomes', () => {
    const failed = segment(
      new SessionBuilder().prompt('deploy').bash('npm run deploy', '', { fail: true }).stop().lines,
      { root: ROOT },
    );
    expect(failed[0]!.outcome).toBe('failed');
    const recovered = segment(
      new SessionBuilder()
        .prompt('build')
        .bash('npm run build', '', { fail: true })
        .bash('npm run build', 'ok')
        .stop().lines,
      { root: ROOT },
    );
    expect(recovered[0]!.outcome).toBe('success');
    expect(recovered[0]!.actions[0]!.pruned).toBe('retried');
  });

  it('scores word overlap', () => {
    expect(overlap('weekly git report', 'git report weekly')).toBe(1);
    expect(overlap('', 'x')).toBe(0);
    expect(isFollowUp('', 'x', 3)).toBe(true);
    expect(isFollowUp('staging', 'deploy', 0)).toBe(true);
    expect(isFollowUp('staging', 'deploy', 4)).toBe(false);
  });
});
