import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import affectedTests, { isTestFile, pytestPaths } from '../library/affected-tests/script.ts';
import catchUp, { dependencyLines, pullRequestOf, sinceDate } from '../library/catch-up/script.ts';
import context, { packageList } from '../library/context/script.ts';
import repoMap from '../library/repo-map/script.ts';
import { files, folder, git, type Repo, repo, run } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
const fresh = (initial?: Record<string, string>) => {
  const r = repo(initial);
  cleanups.push(r.cleanup);
  return r;
};
const env = { GIT_CONFIG_NOSYSTEM: '1' };
const out = (dir: string, name: string) => readFileSync(join(dir, '.reflex/out', name), 'utf8');

const NODE_APP = {
  'package.json': JSON.stringify(
    {
      name: 'shop-api',
      bin: { shop: 'bin/shop.js' },
      scripts: { test: 'node --test', lint: 'eslint .', build: 'tsc' },
      devDependencies: { typescript: '^5.0.0' },
    },
    null,
    2,
  ),
  'package-lock.json': '{}',
  'README.md': '# Shop API\n\nOrders, carts and payments for the shop front end.\n',
  'CLAUDE.md': '# rules\n',
  '.env.example': 'DATABASE_URL=\nSTRIPE_KEY=\n',
  '.github/workflows/ci.yml': 'name: Tests\non: push\n',
  'src/index.ts': 'export function start() {}\n',
  'src/orders/create.ts': 'export function createOrder() {}\n',
  'src/orders/list.ts': 'export function listOrders() {}\n',
  'test/orders.test.ts': 'import { createOrder } from "../src/orders/create";\n',
};

describe('context', () => {
  it('snapshots the stack, commands, layout and git state, and saves a short summary', async () => {
    const r = fresh(NODE_APP);
    r.git('tag', 'v1.0.0');
    const ran = await run(context, r.dir, {}, { env });
    expect(ran.status).toBe('ok');
    const summary = (ran.returned as { summary: string }).summary;
    expect(summary).toContain('shop-api (Shop API): TypeScript 100%');
    expect(summary).toMatch(
      /Commands: test: `npm test`; lint: `npm run lint`.*build: `npm run build`/,
    );
    expect(summary).toContain('Layout: src/ (3)');
    expect(summary).toContain('Agent instructions in CLAUDE.md');
    expect(summary).toContain('latest tag v1.0.0');
    expect(summary).toContain(`commit ${r.git('rev-parse', '--short', 'HEAD')}`);
    expect(summary.length).toBeLessThan(1500);

    const md = out(r.dir, 'context.md');
    expect(md).toContain('Orders, carts and payments for the shop front end.');
    expect(md).toContain('Entry points: bin: shop; src/index.ts');
    expect(md).toContain('CI workflows: Tests');
    expect(md).toContain('Environment variables (from the example file): DATABASE_URL, STRIPE_KEY');
    expect(md).toContain('0 files uncommitted');
    expect(md).not.toMatch(/sk_|password/i);
    const saved = JSON.parse(out(r.dir, 'context.json')) as { head: string; summary: string };
    expect(saved.head).toBe(r.git('rev-parse', 'HEAD'));
    expect(saved.summary).toBe(summary);
    expect(out(r.dir, '.gitignore')).toBe('*\n');
  });

  it('works in a folder that is not a repository, skipping dependencies and build output', async () => {
    const f = folder({
      'pyproject.toml': '[project]\nname = "tool"\n\n[project.scripts]\ntool = "tool.cli:main"\n',
      'tool/cli.py': 'def main():\n    pass\n',
      'node_modules/x/index.js': 'x',
      'dist/out.js': 'x',
    });
    cleanups.push(f.cleanup);
    const ran = await run(context, f.dir, {}, { env });
    expect(ran.status).toBe('ok');
    const summary = (ran.returned as { summary: string }).summary;
    expect(summary).toContain('tool: Python 100%');
    expect(summary).toContain('Not a git repository.');
    expect((ran.returned as { files: number }).files).toBe(2);
    expect(out(f.dir, 'context.md')).toContain('console scripts: tool');
  });
});

describe('context on real-world layouts', () => {
  it('names root code, skips section headings and quote marks, and drops tiny languages', async () => {
    const r = fresh({
      'go.mod': 'module example.com/cli\n\ngo 1.22\n',
      'README.md': '![logo](x.png)\n\n# Overview\n\n> A library for building CLIs.\n',
      'command.go': `package cli\n${'// x\n'.repeat(300)}`,
      'args.go': 'package cli\n',
      'flags.go': 'package cli\n',
      'doc/gen.go': 'package doc\n',
      'scripts/x.sh': 'echo hi\n',
    });
    const ran = await run(context, r.dir, {}, { env });
    const summary = (ran.returned as { summary: string }).summary;
    expect(summary).toMatch(/- cli: Go 99%, about/);
    expect(summary).not.toContain('Shell');
    expect(summary).not.toContain('Overview');
    expect(summary).toContain('Layout: code at the root (3), doc/ (1), scripts/ (1).');
    expect(out(r.dir, 'context.md')).toContain('\nA library for building CLIs.\n');
  });

  it('groups long package lists by folder', () => {
    const many = Array.from({ length: 40 }, (_, i) => `playground/p${i}`);
    expect(packageList(['docs', 'packages/vite', ...many])).toBe(
      'docs, packages/vite, playground/* (40)',
    );
    expect(packageList(['a', 'b'])).toBe('a, b');
  });
});

describe('repo-map', () => {
  it('lists the most-used files first with their definitions, and favors a folder on request', async () => {
    const users = Object.fromEntries(
      Array.from({ length: 4 }, (_, i) => [
        `src/feature${i}.ts`,
        `import { loadSettings, SettingsStore } from './settings';\nexport function feature${i}() {\n  return new SettingsStore(loadSettings());\n}\n`,
      ]),
    );
    const r = fresh({
      'src/settings.ts':
        'export function loadSettings() {\n  return {};\n}\nexport class SettingsStore {\n  constructor(s: object) {}\n}\n',
      'src/api/routes.ts': 'export function registerRoutes() {}\n',
      'src/api/handlers.ts':
        'import { registerRoutes } from "./routes";\nexport function handle() { registerRoutes(); }\n',
      ...users,
    });
    const ran = await run(repoMap, r.dir, {}, { env });
    expect(ran.status).toBe('ok');
    const map = out(r.dir, 'repo-map.md');
    const body = map.split('```text\n')[1]!;
    expect(body.split('\n')[0]).toBe('src/settings.ts');
    expect(body).toContain('  export function loadSettings()  (used in 4 files)');
    expect(body).toContain('  export class SettingsStore  (used in 4 files)');

    await run(repoMap, r.dir, { focus: 'src/api/' }, { env });
    const focused = out(r.dir, 'repo-map.md').split('```text\n')[1]!;
    expect(focused.split('\n')[0]).toMatch(/^src\/api\//);
    expect(out(r.dir, 'repo-map.md')).toContain('favoring src/api');

    const tiny = await run(repoMap, r.dir, { budget: 1000 }, { env });
    expect((tiny.returned as { chars: number }).chars).toBeLessThanOrEqual(1000);
  });
});

describe('catch-up', () => {
  const pushed = () => {
    const r = fresh({
      'package.json': JSON.stringify({
        name: 'app',
        dependencies: { express: '^4.0.0', lodash: '^4.17.0' },
      }),
      'src/a.ts': 'a\n',
    });
    r.git('push', '-q', '-u', 'origin', 'main');
    r.git('tag', 'v1.0.0');
    // Teammates' work, merged on main.
    const t = (name: string) => [
      '-c',
      `user.name=${name}`,
      '-c',
      `user.email=${name.toLowerCase()}@example.com`,
    ];
    files(r.dir, { 'src/orders/create.ts': 'x\n' });
    r.git('add', '-A');
    r.git(...t('Priya'), 'commit', '-q', '-m', 'feat(orders): create orders from carts');
    files(r.dir, { 'src/a.ts': 'b\n' });
    r.git('add', '-A');
    r.git(...t('Sam'), 'commit', '-q', '-m', 'fix: rounding in totals');
    r.git('checkout', '-q', '-b', 'feature/auth');
    files(r.dir, {
      'src/auth/login.ts': 'x\n',
      'package.json': JSON.stringify({
        name: 'app',
        dependencies: { express: '^5.0.0', zod: '^3.23.0' },
      }),
    });
    r.git('add', '-A');
    r.git(...t('Sam'), 'commit', '-q', '-m', 'feat(auth)!: sessions replace tokens');
    r.git('checkout', '-q', 'main');
    r.git(
      ...t('Sam'),
      'merge',
      '--no-ff',
      '-q',
      '-m',
      'Merge pull request #7 from team/feature-auth\n\nLog in with sessions',
      'feature/auth',
    );
    r.git('rm', '-q', 'src/a.ts');
    r.git(...t('Priya'), 'commit', '-q', '-m', 'refactor: drop the old helper (#9)');
    r.git('tag', 'v2.0.0');
    r.git('push', '-q', '--tags', 'origin', 'main');
    // The user has not pulled yet.
    r.git('reset', '-q', '--hard', 'v1.0.0');
    return r;
  };

  it('summarizes what landed on the default branch since a tag', async () => {
    const r = pushed();
    const ran = await run(catchUp, r.dir, { since: 'v1.0.0' }, { env });
    expect(ran.status).toBe('ok');
    expect(ran.returned).toMatchObject({ commits: 4, authors: 2, pullRequests: 2, notPulled: 5 });
    const md = out(r.dir, 'catch-up.md');
    expect(md).toContain('4 commits by 2 people on origin/main v1.0.0');
    expect(md).toContain('Your local main is 5 commits behind');
    expect(md).toMatch(/## Breaking changes\n\n- sessions replace tokens/);
    expect(md).toContain('- #7 Log in with sessions (Sam)');
    // Squash-merged #9 is a commit like the others; only the merge-commit pull request is listed.
    expect(md).not.toContain('- #9');
    expect(md).toContain('Also: 1 refactor.');
    expect(md).toContain('- orders: create orders from carts');
    expect(md).toContain('- rounding in totals');
    expect(md).toMatch(/- src: \d commits/);
    expect(md).toContain('- v2.0.0');
    expect(md).toContain('- added zod ^3.23.0 (package.json)');
    expect(md).toContain('- removed lodash (package.json)');
    expect(md).toContain('- changed express ^4.0.0 → ^5.0.0 (package.json)');
    expect(md).toContain('1 deleted: src/a.ts');
  });

  it('starts from the last catch-up the next time', async () => {
    const r = pushed();
    await run(catchUp, r.dir, { since: 'v1.0.0' }, { env });
    const again = await run(catchUp, r.dir, {}, { env });
    expect(again.returned).toMatchObject({ commits: 0 });
    expect(out(r.dir, 'catch-up.md')).toContain(
      'Nothing new on origin/main since your last catch-up.',
    );
  });

  it('refuses a starting point it cannot read', async () => {
    const r = pushed();
    const ran = await run(catchUp, r.dir, { since: 'not-a-ref' }, { env });
    expect(ran.status).toBe('aborted');
  });

  it('collapses one change made in many manifests', () => {
    const bump = (m: string) => ({
      manifest: m,
      added: [],
      removed: [],
      changed: ['vite ^8.3 → ^8.4'],
    });
    expect(
      dependencyLines([
        bump('a/package.json'),
        bump('b/package.json'),
        { manifest: 'package.json', added: ['zod ^3'], removed: [], changed: [] },
      ]),
    ).toEqual(['- changed vite ^8.3 → ^8.4 (2 manifests)', '- added zod ^3 (package.json)']);
    expect(
      dependencyLines(
        [{ manifest: 'm', added: ['a 1', 'b 1', 'c 1'], removed: [], changed: [] }],
        2,
      ),
    ).toEqual(['- added a 1 (m)', '- added b 1 (m)', '- …and 1 more']);
  });

  it('reads times and pull request titles', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    expect(sinceDate('3 days', now)).toBe('2026-11-30T12:00:00.000Z');
    expect(sinceDate('last week', now)).toBe('2026-11-26T12:00:00.000Z');
    expect(sinceDate('2 hours ago', now)).toBe('2026-12-03T10:00:00.000Z');
    expect(sinceDate('2026-11-20', now)).toBe('2026-11-20');
    expect(sinceDate('v1.2.0', now)).toBeNull();
    expect(pullRequestOf('Merge pull request #12 from a/b', 'Add search\n\nbody')).toEqual({
      number: 12,
      title: 'Add search',
    });
    expect(pullRequestOf('feat: search (#40)', '')).toEqual({ number: 40, title: 'feat: search' });
    expect(
      pullRequestOf("Merge branch 'x' into 'main'", 'Add search\n\nSee merge request group/app!3'),
    ).toEqual({ number: 3, title: 'Add search' });
    expect(pullRequestOf('fix: plain', '')).toBeNull();
  });
});

describe('affected-tests', () => {
  it('knows test files from the helpers and apps around them', () => {
    for (const f of [
      'tests/test_app.py',
      'pkg/x_test.py',
      'a_test.go',
      'src/a.test.ts',
      'src/__tests__/b.ts',
      'test/app.router.js',
      'tests/unit/x.mjs',
    ])
      expect(isTestFile(f), f).toBe(true);
    for (const f of [
      'tests/conftest.py',
      'tests/test_apps/app.py',
      'a.go',
      'test/support/env.js',
      'test/fixtures/x.js',
      'src/testing.ts',
    ])
      expect(isTestFile(f), f).toBe(false);
  });

  it('reads pytest testpaths', () => {
    expect(
      pytestPaths(
        '[tool.pytest.ini_options]\ntestpaths = ["tests", "./more/"]\n\n[tool.x]\n',
        null,
      ),
    ).toEqual(['tests', 'more']);
    expect(pytestPaths(null, '[pytest]\ntestpaths = tests integration\n')).toEqual([
      'tests',
      'integration',
    ]);
    expect(pytestPaths('[project]\nname="x"\n', null)).toBeNull();
  });

  const project = () =>
    fresh({
      'package.json': JSON.stringify({
        name: 'calc',
        type: 'module',
        scripts: { test: 'node --test' },
      }),
      'src/math.mjs': 'export const add = (a, b) => a + b;\n',
      'src/money.mjs':
        "import { add } from './math.mjs';\nexport const total = (xs) => xs.reduce(add, 0);\n",
      'src/strings.mjs': 'export const upper = (s) => s.toUpperCase();\n',
      'src/unused.mjs': 'export const nothing = 1;\n',
      'test/money.test.mjs':
        "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { total } from '../src/money.mjs';\ntest('total', () => assert.equal(total([1, 2]), 3));\n",
      'test/strings.test.mjs':
        "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { upper } from '../src/strings.mjs';\nimport data from './fixtures/words.json' with { type: 'json' };\ntest('upper', () => assert.equal(upper(data[0]), 'A'));\n",
      'test/fixtures/words.json': '["a"]\n',
    });

  it('follows imports from a changed file to the tests that reach it, and runs only those', async () => {
    const r = project();
    files(r.dir, {
      'src/math.mjs': 'export const add = (a, b) => a + b; // faster\n',
      'src/unused.mjs': 'export const nothing = 2;\n',
    });
    const ran = await run(affectedTests, r.dir, {}, { env });
    expect(ran.status).toBe('ok');
    expect(ran.returned).toMatchObject({
      tests: ['test/money.test.mjs'],
      everything: false,
      untested: ['src/unused.mjs'],
      passed: true,
    });
    expect(ran.logs).toContain('2 changed files (uncommitted changes) reach 1 of 2 test files.');
    expect(ran.logs).toMatch(/✓ node/);
  });

  it('finds tests through fixtures they name, and reports failures', async () => {
    const r = project();
    files(r.dir, { 'test/fixtures/words.json': '["b"]\n' });
    const ran = await run(affectedTests, r.dir, {}, { env });
    expect(ran.status).toBe('aborted');
    expect(readFileSync(join(r.dir, '.reflex/out/affected-tests.md'), 'utf8')).toContain('node');
  });

  it('treats a root config change as affecting every test, and only lists when asked', async () => {
    const r = project();
    files(r.dir, {
      'package.json': JSON.stringify({
        name: 'calc',
        type: 'module',
        scripts: { test: 'node --test' },
        version: '1.0.1',
      }),
    });
    const ran = await run(affectedTests, r.dir, { mode: 'list' }, { env });
    expect(ran.returned).toMatchObject({ everything: true, passed: null });
    expect((ran.returned as { tests: string[] }).tests).toHaveLength(2);
  });

  it("uses the branch's own commits when nothing is uncommitted, or a given base", async () => {
    const r: Repo = project();
    r.git('checkout', '-q', '-b', 'topic');
    r.commit('feat: shout', {
      'src/strings.mjs': 'export const upper = (s) => s.toUpperCase();\nexport const shout = 1;\n',
    });
    const ran = await run(affectedTests, r.dir, { mode: 'list' }, { env });
    expect(ran.returned).toMatchObject({ tests: ['test/strings.test.mjs'] });
    expect(ran.logs).toContain("this branch's commits (since main)");
    const based = await run(affectedTests, r.dir, { mode: 'list', base: 'main' }, { env });
    expect(based.returned).toMatchObject({ tests: ['test/strings.test.mjs'] });
    expect(git(r.dir, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(r.dir, '.reflex/out/affected-tests.md'))).toBe(false);
  });
});
