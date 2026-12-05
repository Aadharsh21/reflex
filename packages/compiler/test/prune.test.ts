import { describe, expect, it } from 'vitest';
import { salientTokens } from '../src/prune.ts';
import { segment } from '../src/segment.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

/** Each case: a session and, per tool call in order, whether a script needs it (true) or not. */
const LABELED: { name: string; build: (b: SessionBuilder) => SessionBuilder; useful: boolean[] }[] =
  [
    {
      name: 'version bump with a look-around',
      build: (b) =>
        b
          .prompt('bump the patch version')
          .bash('ls', 'package.json\nsrc\nREADME.md')
          .read('README.md', '# App\nSome docs')
          .read('package.json', '{"name":"app","version":"1.4.2"}')
          .edit('package.json', '"version":"1.4.2"', '"version":"1.4.3"')
          .stop('Bumped app from 1.4.2 to 1.4.3.'),
      useful: [false, false, true, true],
    },
    {
      name: 'search, read, edit chain',
      build: (b) =>
        b
          .prompt('rename getUser to fetchUser')
          .grep('getUser', 'src/api/users.ts:12: export function getUser()')
          .glob('**/*.md', ['docs/intro.md'])
          .read('src/api/users.ts', 'export function getUser() {}')
          .edit('src/api/users.ts', 'getUser', 'fetchUser')
          .stop('Renamed in src/api/users.ts.'),
      useful: [true, false, true, true],
    },
    {
      // The second live eval: Grep found the version, and `sed` used it regex-escaped.
      name: 'a search whose value a later sed pattern uses escaped',
      build: (b) =>
        b
          .prompt('update the acme-cli version in README.md to 1.5.0')
          .grep('acme-cli', 'README.md:3:npm i -g acme-cli@1.4.0')
          .bash("sed -i 's/acme-cli@1\\.4\\.0/acme-cli@1.5.0/g' README.md", '')
          .stop('Updated.'),
      useful: [true, true],
    },
    {
      name: 'failed attempt then fix',
      build: (b) =>
        b
          .prompt('run the build')
          .bash('npm run biuld', '', { fail: true, stderr: 'Missing script: biuld' })
          .bash('cat package.json', '{"scripts":{"build":"tsc"}}')
          .bash('npm run build', 'compiled 12 files')
          .stop('Build passed: compiled 12 files.'),
      useful: [false, false, true],
    },
    {
      name: 'report from git log',
      build: (b) =>
        b
          .prompt('write a weekly report from git history')
          .bash('git status', 'nothing to commit')
          .bash(
            'git log --since="1 week ago" --oneline',
            'a1b2c3d fix: login redirect\ne4f5a6b feat: dark-mode toggle',
          )
          .write('reports/week-47.md', '- fix: login redirect\n- feat: dark-mode toggle')
          .stop('Wrote reports/week-47.md.'),
      useful: [false, true, true],
    },
    {
      name: 'test run reported back',
      build: (b) =>
        b
          .prompt('run the unit tests and tell me what failed')
          .read('vitest.config.ts', 'export default {}')
          .bash(
            'npx vitest run',
            'FAIL src/date.test.ts > formats ISO weeks\nTests 1 failed | 41 passed',
          )
          .stop('One failure: src/date.test.ts (formats ISO weeks); 41 passed.'),
      useful: [false, true],
    },
    {
      name: 'scaffold from a template',
      build: (b) =>
        b
          .prompt('scaffold a Card component with a test')
          .glob('src/components/*', ['src/components/Button.tsx', 'src/components/Button.test.tsx'])
          .read(
            'src/components/Button.tsx',
            'export function Button() { return <button className="btn-primary" /> }',
          )
          .write(
            'src/components/Card.tsx',
            'export function Card() { return <div className="btn-primary card" /> }',
          )
          .write('src/components/Card.test.tsx', 'test("Card", () => {})')
          .stop('Added Card and its test.'),
      useful: [true, true, true, true],
    },
    {
      name: 'curious reads that went nowhere',
      build: (b) =>
        b
          .prompt('add a health route')
          .read('src/server.ts', 'app.get("/users", listUsers)')
          .read('src/db.ts', 'export const pool = createPool()')
          .read('.eslintrc.json', '{"rules": {}}')
          .edit(
            'src/server.ts',
            'app.get("/users", listUsers)',
            'app.get("/users", listUsers)\napp.get("/health", health)',
          )
          .bash('npm test', 'Tests 9 passed')
          .stop('Added /health; 9 tests pass.'),
      useful: [true, false, false, true, true],
    },
    {
      name: 'push after commit',
      build: (b) =>
        b
          .prompt('commit and push')
          .bash('git diff --stat', ' src/a.ts | 2 +-')
          .bash('git add -A && git commit -m "fix: a"', '[main 9f8e7d6] fix: a')
          .bash('git push', 'To origin\n   1a2b..9f8e  main -> main')
          .stop('Pushed 9f8e7d6 to main.'),
      useful: [false, true, true],
    },
    {
      name: 'mcp lookup feeding an edit',
      build: (b) =>
        b
          .prompt('update the docs link to the latest release')
          .tool('mcp__github__get_latest_release', { repo: 'a/b' }, { tag_name: 'v3.2.0' })
          .tool('mcp__github__list_issues', { repo: 'a/b' }, { issues: ['#12 crash on start'] })
          .edit('README.md', 'releases/tag/v3.1.0', 'releases/tag/v3.2.0')
          .stop('Docs now link v3.2.0.'),
      useful: [true, false, true],
    },
    {
      name: 'failed with no retry stays failed',
      build: (b) =>
        b
          .prompt('deploy')
          .bash('npm run deploy', '', { fail: true, stderr: 'not logged in' })
          .stop('Deploy failed: not logged in.'),
      useful: [false],
    },
  ];

describe('exploration pruning', () => {
  it('removes exploration with at least 90% precision and keeps every useful step', () => {
    let removed = 0;
    let removedCorrectly = 0;
    let usefulLost = 0;
    const notes: string[] = [];
    for (const c of LABELED) {
      const [ep] = segment(c.build(new SessionBuilder(c.name)).lines, { root: ROOT });
      const actions = ep!.actions;
      expect(actions.length, c.name).toBe(c.useful.length);
      actions.forEach((a, i) => {
        const kept = a.pruned === null;
        if (!kept) {
          removed++;
          if (!c.useful[i]) removedCorrectly++;
          else {
            usefulLost++;
            notes.push(`${c.name}: removed useful #${i} (${a.tool})`);
          }
        } else if (!c.useful[i]) notes.push(`${c.name}: kept exploration #${i} (${a.tool})`);
      });
    }
    const precision = removedCorrectly / removed;
    if (process.env.REFLEX_PRINT_METRICS)
      console.log(
        `pruning precision ${removedCorrectly}/${removed}; useful lost ${usefulLost}; notes: ${notes.join('; ')}`,
      );
    expect(precision, notes.join('\n')).toBeGreaterThanOrEqual(0.9);
    expect(usefulLost, notes.join('\n')).toBe(0);
  });

  it('labels why an action was pruned', () => {
    const [ep] = segment(
      new SessionBuilder()
        .prompt('build')
        .bash('npm run biuld', '', { fail: true })
        .bash('npm run build', 'ok')
        .bash('npm run lint', '', { fail: true })
        .stop().lines,
      { root: ROOT },
    );
    expect(ep!.actions.map((a) => a.pruned)).toEqual(['retried', null, 'failed']);
  });

  it('finds distinctive tokens and skips common words', () => {
    const t = salientTokens('the version is 1.4.2 in src/app.ts for getUserName and the');
    expect([...t]).toEqual(
      expect.arrayContaining([
        '1.4.2',
        'src/app.ts',
        'getUserName',
        'version'.length > 99 ? '' : 'getUserName',
      ]),
    );
    expect(t.has('the')).toBe(false);
  });
});
