import type { JournalLine } from '@reflex/core/journal';
import { describe, expect, it } from 'vitest';
import { findRepeats } from '../src/cluster.ts';
import { isFollowUp, overlap, sameWithNewValue, segment } from '../src/segment.ts';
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
    // Relabeled from C (ADR 0033): the task again for another file is a repeat, not a refinement.
    ['same for format.js', 'N'],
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

  it.each([
    ['the same with 1.5.0', 'bump the version to 1.4.0 and add a changelog entry', '1.5.0'],
    [
      'now do the same thing for v1.5.0 please',
      'bump the version to 1.4.0 and add a changelog entry',
      '1.5.0',
    ],
    ['again with version 1.5.0.', 'bump the version to 1.4.0 and add a changelog entry', '1.5.0'],
  ])('writes "%s" out in full', (prompt, first, v) => {
    expect(sameWithNewValue(prompt, first)).toBe(first.replace('1.4.0', v));
  });

  it('replaces every use of the value and keeps its v prefix', () => {
    expect(
      sameWithNewValue('same with 1.3.0', 'release 1.2.0: add "## 1.2.0", tag it v1.2.0'),
    ).toBe('release 1.3.0: add "## 1.3.0", tag it v1.3.0');
    expect(sameWithNewValue('same for Card', 'Scaffold a Button component')).toBe(
      'Scaffold a Card component',
    );
  });

  it.each([
    ['do the same for timeout', 'migrate config key apiUrl to api.baseUrl'],
    ['the same with 1.5.0 and push it', 'bump the version to 1.4.0'],
    ['the same with 1.5.0', 'move from 1.3.0 to 1.4.0'],
    ['the same with 1.4.0', 'bump the version to 1.4.0'],
    ['the same again', 'bump the version to 1.4.0'],
    ['same for src/b.ts', 'bump the version to 1.4.0'],
  ])('keeps "%s" a follow-up when the changed value is unclear', (prompt, first) => {
    expect(sameWithNewValue(prompt, first)).toBeNull();
    expect(isFollowUp(prompt, first, 1)).toBe(true);
  });

  it('counts "the same with X" as a repeat of the request before it', () => {
    const b = new SessionBuilder().start('aaa');
    const bump = (from: string, to: string) =>
      b
        .read('package.json', `{"version": "${from}"}`)
        .edit('package.json', `"version": "${from}"`, `"version": "${to}"`)
        .edit('CHANGELOG.md', '# Changelog\n', `# Changelog\n\n## ${to}\n`)
        .stop();
    b.prompt('bump the version to 1.4.0 and add a changelog entry');
    bump('1.3.0', '1.4.0');
    b.prompt('the same with 1.5.0');
    bump('1.4.0', '1.5.0');
    b.prompt('the same with 1.6.0');
    bump('1.5.0', '1.6.0');
    const eps = segment(b.lines, { root: ROOT });
    expect(eps.map((e) => e.prompts)).toEqual([
      ['bump the version to 1.4.0 and add a changelog entry'],
      ['bump the version to 1.5.0 and add a changelog entry'],
      ['bump the version to 1.6.0 and add a changelog entry'],
    ]);
    const clusters = findRepeats(eps);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.episodes).toHaveLength(3);
  });

  it('scores word overlap', () => {
    expect(overlap('weekly git report', 'git report weekly')).toBe(1);
    expect(overlap('', 'x')).toBe(0);
    expect(isFollowUp('', 'x', 3)).toBe(true);
    expect(isFollowUp('staging', 'deploy', 0)).toBe(true);
    expect(isFollowUp('staging', 'deploy', 4)).toBe(false);
  });
});

describe('the folder Claude left its shell in (live run of 2026-12-31)', () => {
  /** Commands with the folder the shell was in after each one, as the hook reports it. */
  function commands(steps: [string, string][], tool = 'Bash', root = ROOT): unknown[] {
    const line = (event: JournalLine['event'], cwd: string, data: object, i: number) =>
      ({ v: 1, ts: i, event, session: 's', cwd, data }) as JournalLine;
    const lines = [
      line('user-prompt-submit', root, { prompt: 'do it' }, 0),
      ...steps.map(([command, cwd], i) =>
        line('post-tool-use', cwd, { tool, input: { command }, response: { stdout: '' } }, i + 1),
      ),
    ];
    return segment(lines, { root })[0]!.actions.map((a) => a.args.command);
  }
  const SUB = `${ROOT}/src/locales`;
  const after = (command: string, tool?: string) =>
    commands(
      [
        ['cd src/locales', SUB],
        [command, SUB],
      ],
      tool,
    )[1];

  it('starts the next command in that folder', () => {
    expect(
      commands([
        ['cd src/locales && ls', SUB],
        ['node -e "x" && grep -n promo *.json', SUB],
        [`cd ${ROOT} && git add -A`, ROOT],
        ['git status', ROOT],
      ]),
    ).toEqual([
      'cd src/locales && ls',
      'cd src/locales && node -e "x" && grep -n promo *.json',
      'git add -A',
      'git status',
    ]);
  });

  it.each([
    ['cd ../.. && ls', 'ls'],
    ['cd .. && ls', 'cd src && ls'],
    ['cd de; ls', 'cd src/locales/de; ls'],
    ['cd "../my docs" && ls', "cd 'src/my docs' && ls"],
    ['cd . && ls', 'cd src/locales && ls'],
    [`cd ${ROOT}/lib && ls`, 'cd lib && ls'],
    ['cd "$DIR" && ls', 'cd src/locales && cd "$DIR" && ls'],
    ['a & b', 'cd src/locales; a & b'],
    ['# note\nls', 'cd src/locales && # note\nls'],
  ])('joins "%s"', (command, expected) => {
    expect(after(command)).toBe(expected);
  });

  it('uses ; in PowerShell, which may have no &&', () => {
    expect(after('Get-ChildItem', 'PowerShell')).toBe('cd src/locales; Get-ChildItem');
    expect(after('Set-Location ..; ls', 'PowerShell')).toBe('Set-Location src; ls');
  });

  it('reads Windows folders', () => {
    const root = 'C:\\Users\\dev\\repo';
    expect(
      commands(
        [
          ['cd src/locales', 'c:\\Users\\dev\\repo\\src\\locales'],
          ['ls', 'c:\\Users\\dev\\repo\\src\\locales'],
          ['cd /c/Users/dev/repo && ls', root],
        ],
        'Bash',
        root,
      ),
    ).toEqual(['cd src/locales', 'cd src/locales && ls', 'ls']);
  });

  it('names a folder outside the repo, so the sandbox can refuse it', () => {
    expect(
      commands([
        ['cd /srv/other', '/srv/other'],
        ['touch x', '/srv/other'],
      ])[1],
    ).toBe('cd /srv/other && touch x');
  });

  it('carries the folder into the next request', () => {
    const b = new SessionBuilder().start().prompt('look at the locales').bash('cd src/locales');
    b.stop().prompt('add a key to every language file').bash('touch new.json').stop();
    for (const l of b.lines.slice(2)) l.cwd = SUB;
    const eps = segment(b.lines, { root: ROOT });
    expect(eps[1]!.actions[0]!.args.command).toBe('cd src/locales && touch new.json');
  });

  it('searches from that folder', () => {
    const b = new SessionBuilder().start().prompt('find it').bash('cd src/locales');
    b.glob('*.json', []).grep('promo', '').stop();
    for (const l of b.lines.slice(2)) l.cwd = SUB;
    const [, glob, grep] = segment(b.lines, { root: ROOT })[0]!.actions;
    expect([glob!.args.path, grep!.args.path]).toEqual(['src/locales', 'src/locales']);
  });
});
