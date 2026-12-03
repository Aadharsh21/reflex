import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildImportGraph,
  commandsFor,
  countLine,
  dependents,
  detectProject,
  extractFailures,
  formatFailures,
  goModulePath,
  isCode,
  isLockfile,
  looksMissing,
  pathKind,
  reportFiles,
  tail,
  tsconfigAliases,
  workspacePackages,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const MAX_BYTES = 512_000;
/** A change here can affect every test below the file's folder. */
const CONFIG =
  /(?:^|\/)(?:package\.json|tsconfig[\w.-]*\.json|(?:vitest|vite|jest|babel|playwright)\.config\.\w+|\.babelrc|pytest\.ini|conftest\.py|setup\.cfg|tox\.ini|pyproject\.toml|go\.mod|go\.sum|\.env\.test)$/;
const GRAPHED = /\.(?:[cm]?[jt]sx?|py|go|vue|svelte)$/;

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const under = (file: string, dir: string) => !dir || file.startsWith(`${dir}/`);
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * A file a test runner runs, not just one under a test folder: conftest.py, fixtures, helpers
 * and apps used by tests are not tests.
 */
export function isTestFile(path: string): boolean {
  const base = path.split('/').pop()!;
  if (path.endsWith('.py')) return /^test_.*\.py$|_test\.py$/.test(base);
  if (path.endsWith('.go')) return base.endsWith('_test.go');
  if (/\.(?:[cm]?[jt]sx?)$/.test(path)) {
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(base) || /(?:^|\/)__tests__\//.test(path))
      return true;
    // Mocha-style test folders: test/app.js, but not their fixtures and helpers.
    return (
      /^(?:.*\/)?tests?\//.test(path) &&
      !/\/(?:fixtures?|support|helpers?|utils?|mocks?|__mocks__|__snapshots__|data)\//.test(path)
    );
  }
  return pathKind(path) === 'test' && isCode(path);
}

/** pytest's configured `testpaths`, when set (tests elsewhere, like examples, are not run). */
export function pytestPaths(pyproject: string | null, ini: string | null): string[] | null {
  const pick = (text: string) => {
    const m = /^\s*testpaths\s*=\s*(\[[^\]]*\]|[^\n]+)/m.exec(text);
    if (!m) return null;
    const list = [...m[1]!.matchAll(/["']([^"']+)["']/g)].map((x) => x[1]!);
    return (list.length ? list : m[1]!.trim().split(/\s+/)).map((p) =>
      p.replace(/^\.\//, '').replace(/\/$/, ''),
    );
  };
  const section =
    pyproject && /\[tool\.pytest\.ini_options\]([\s\S]*?)(?:\n\[|$)/.exec(pyproject)?.[1];
  return (section ? pick(section) : null) ?? (ini ? pick(ini) : null);
}

type Runner = 'vitest' | 'jest' | 'mocha' | 'node' | 'pytest' | 'go' | null;

/** The runner for a JS test file: the nearest package.json that depends on one, else node:test. */
function jsRunner(
  file: string,
  read: (p: string) => string | null,
): { runner: Runner; dir: string } {
  let dir = dirOf(file);
  for (;;) {
    const text = read(dir ? `${dir}/package.json` : 'package.json');
    if (text) {
      try {
        const pkg = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        for (const r of ['vitest', 'jest', 'mocha'] as const)
          if (deps[r]) return { runner: r, dir };
      } catch {}
    }
    if (!dir) break;
    dir = dirOf(dir);
  }
  const src = read(file) ?? '';
  return {
    runner: /from ['"]node:test['"]|require\(['"]node:test['"]\)/.test(src) ? 'node' : null,
    dir: '',
  };
}

export default defineReflex({
  name: 'affected-tests',
  description:
    'Run only the tests my changes can affect: follow imports from the changed files to the tests that reach them, then run those tests with the project runner',
  aliases: ['related-tests', 'impacted-tests', 'test-changes', 'smart-test'],
  examples: [
    'run the tests affected by my changes',
    'which tests cover what I changed',
    'test only what I changed',
    { prompt: 'list the tests my changes affect', params: { mode: 'list' } },
    'run the related tests for this branch',
  ],
  params: z.object({
    base: z
      .string()
      .optional()
      .describe('Compare against this branch or commit instead of the uncommitted changes'),
    mode: z
      .enum(['run', 'list'])
      .default('run')
      .describe('Run the affected tests, or only list them'),
  }),
  requires: ['git'],
  effects: ['read', 'local-write'],
  output: z.object({
    changed: z.number(),
    tests: z.array(z.string()),
    everything: z.boolean(),
    untested: z.array(z.string()),
    passed: z.boolean().nullable(),
  }),

  async run({ params, sh, fs, step, log, abort, env }) {
    const git = sh.as('read');
    const read = (p: string) => {
      try {
        return readFileSync(join(env.cwd, p), 'utf8');
      } catch {
        return null;
      }
    };

    const changes = await step('find the changed files', async () => {
      const lines = (r: { stdout: string }) =>
        r.stdout
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
      const untracked = lines(await git`git ls-files --others --exclude-standard`.quiet());
      if (params.base) {
        const mb = (await git`git merge-base ${params.base} HEAD`.nothrow().quiet()).stdout.trim();
        if (!mb) abort(`${params.base} is not a branch or commit here.`);
        return {
          files: [
            ...new Set([...lines(await git`git diff --name-only ${mb}`.quiet()), ...untracked]),
          ],
          against: params.base,
        };
      }
      const dirty = [
        ...new Set([
          ...lines(await git`git diff --name-only HEAD`.nothrow().quiet()),
          ...untracked,
        ]),
      ];
      if (dirty.length) return { files: dirty, against: 'uncommitted changes' };
      // Nothing uncommitted: use this branch's own commits.
      for (const b of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
        const mb = (await git`git merge-base ${b} HEAD`.nothrow().quiet()).stdout.trim();
        const head = (await git`git rev-parse HEAD`.nothrow().quiet()).stdout.trim();
        if (mb && mb !== head)
          return {
            files: lines(await git`git diff --name-only ${mb}`.quiet()),
            against: `this branch's commits (since ${b})`,
          };
      }
      return { files: [], against: 'uncommitted changes' };
    });
    if (!changes.files.length) {
      log('Nothing changed, so no tests are affected.');
      return { changed: 0, tests: [], everything: false, untested: [], passed: null };
    }

    const plan = await step('follow imports to the tests', async () => {
      const files = (await git`git ls-files -z --cached --others --exclude-standard`.quiet()).stdout
        .split('\0')
        .filter(Boolean);
      const fileSet = new Set(files);
      const testpaths = pytestPaths(read('pyproject.toml'), read('pytest.ini'));
      const tests = files.filter(
        (f) =>
          isTestFile(f) && (!f.endsWith('.py') || !testpaths || testpaths.some((t) => under(f, t))),
      );
      const sources: { path: string; text: string }[] = [];
      for (const f of files) {
        if (!GRAPHED.test(f) || /(?:^|\/)node_modules\//.test(f)) continue;
        try {
          if (statSync(join(env.cwd, f)).size > MAX_BYTES) continue;
        } catch {
          continue;
        }
        const text = read(f);
        if (text !== null) sources.push({ path: f, text });
      }
      const aliases = {
        ...tsconfigAliases(read('tsconfig.base.json') ?? '{}'),
        ...tsconfigAliases(read('tsconfig.json') ?? '{}'),
      };
      const manifests = files
        .filter((f) => f.endsWith('package.json'))
        .map((path) => ({ path, text: read(path) ?? '' }));
      const goMod = read('go.mod');
      const graph = buildImportGraph(sources, {
        files: fileSet,
        aliases,
        packages: workspacePackages(manifests),
        goModule: goMod ? goModulePath(goMod) : null,
      });

      const changed = changes.files.filter((f) => !/(?:^|\/)node_modules\//.test(f));
      // Config, manifest or lockfile changes reach every test below their folder.
      const scopes = changed.filter((f) => CONFIG.test(f) || isLockfile(f)).map(dirOf);
      const everything = scopes.includes('');
      const picked = new Set<string>();
      for (const s of scopes) for (const t of tests) if (under(t, s)) picked.add(t);
      const reach = dependents(graph, changed);
      for (const f of reach) if (tests.includes(f)) picked.add(f);
      // Fixtures and snapshots: tests that name the changed file.
      const texts = new Map(sources.map((s) => [s.path, s.text]));
      for (const f of changed) {
        if (GRAPHED.test(f) || pathKind(f) === 'doc' || CONFIG.test(f) || isLockfile(f)) continue;
        const base = f.split('/').pop()!;
        const stem = base.replace(/\.snap$/, '');
        for (const t of tests)
          if (
            texts.get(t)?.includes(base) ||
            (base.endsWith('.snap') && f.includes('__snapshots__') && t.endsWith(stem))
          )
            picked.add(t);
      }
      // Changed source files that no test reaches.
      const untested = changed.filter((f) => {
        if (!GRAPHED.test(f) || pathKind(f) !== 'source' || !fileSet.has(f)) return false;
        for (const d of dependents(graph, [f])) if (tests.includes(d)) return false;
        return true;
      });
      return { tests: [...picked].sort(), everything, untested, total: tests.length, changed };
    });

    const lines = [
      `${plan.changed.length} changed file${plan.changed.length === 1 ? '' : 's'} (${changes.against}) reach ${plan.everything ? `every test (a root config or dependency file changed; ${plan.total} tests)` : `${plan.tests.length} of ${plan.total} test files`}.`,
    ];
    if (!plan.everything && plan.tests.length)
      lines.push(
        ...plan.tests.slice(0, 40).map((t) => `  ${t}`),
        ...(plan.tests.length > 40 ? [`  …and ${plan.tests.length - 40} more`] : []),
      );
    if (plan.untested.length)
      lines.push(
        `No test reaches ${plan.untested.length} changed file${plan.untested.length === 1 ? '' : 's'}: ${plan.untested.slice(0, 10).join(', ')}${plan.untested.length > 10 ? ', …' : ''}`,
      );
    log(lines.join('\n'));

    const result = {
      changed: plan.changed.length,
      tests: plan.tests,
      everything: plan.everything,
      untested: plan.untested,
    };
    if (params.mode === 'list' || (!plan.everything && !plan.tests.length))
      return { ...result, passed: null };

    // ---- run them ---------------------------------------------------------------------------
    const project = await step('find the test runner', () => detectProject(fs, env.os));
    const pm = project.packageManager;
    const exec =
      pm === 'pnpm'
        ? 'pnpm exec'
        : pm === 'yarn'
          ? 'yarn'
          : pm === 'bun'
            ? 'bunx'
            : 'npx --no-install';
    const commands: { label: string; command: string }[] = [];
    if (plan.everything) {
      const full = commandsFor(project, 'test');
      if (!full.length)
        abort('Every test is affected, but no test command was found. Run your tests directly.');
      commands.push({ label: full[0]!.label, command: full[0]!.command });
    } else {
      const groups = new Map<string, { runner: Runner; dir: string; files: string[] }>();
      const unknown: string[] = [];
      for (const t of plan.tests) {
        let g: { runner: Runner; dir: string };
        if (/\.(?:[cm]?[jt]sx?|vue|svelte)$/.test(t)) g = jsRunner(t, read);
        else if (t.endsWith('.py')) g = { runner: 'pytest', dir: '' };
        else if (t.endsWith('.go')) g = { runner: 'go', dir: '' };
        else g = { runner: null, dir: '' };
        if (!g.runner) {
          unknown.push(t);
          continue;
        }
        const key = `${g.runner}\0${g.dir}`;
        const e = groups.get(key) ?? { ...g, files: [] };
        e.files.push(g.dir ? t.slice(g.dir.length + 1) : t);
        groups.set(key, e);
      }
      const py = (await fs.exists('uv.lock'))
        ? 'uv run pytest'
        : (await fs.exists('poetry.lock'))
          ? 'poetry run pytest'
          : `${env.os === 'win32' ? 'python' : 'python3'} -m pytest`;
      for (const g of groups.values()) {
        const files = g.files.map(q).join(' ');
        const cmd =
          g.runner === 'vitest'
            ? `${exec} vitest run ${files}`
            : g.runner === 'jest'
              ? `${exec} jest ${files}`
              : g.runner === 'mocha'
                ? `${exec} mocha ${files}`
                : g.runner === 'node'
                  ? `node --test ${files}`
                  : g.runner === 'pytest'
                    ? `${py} -q ${files}`
                    : `go test ${[...new Set(g.files.map((f) => `./${dirOf(f)}`.replace(/\/$/, '')))].map(q).join(' ')}`;
        commands.push({
          label: `${g.runner}${g.dir ? ` (${g.dir})` : ''}`,
          command: g.dir ? `cd ${q(g.dir)} && ${cmd}` : cmd,
        });
      }
      if (unknown.length)
        log(
          `No runner found for ${unknown.length} test file${unknown.length === 1 ? '' : 's'}: ${unknown.slice(0, 5).join(', ')}`,
        );
    }

    const quiet = sh.with({ env: { CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', TERM: 'dumb' } });
    const failedReports: string[] = [];
    let passed = true;
    for (const c of commands) {
      await step(`run ${c.label}`, async () => {
        const t0 = Date.now();
        const r = await quiet.raw(c.command).nothrow().quiet();
        const out = `${r.stdout}\n${r.stderr}`;
        const secs = ((Date.now() - t0) / 1000).toFixed(1);
        if (
          /No test files found|no tests ran|no test files/i.test(out) &&
          !/\bfail(?:ed|ure)/i.test(out.replace(/No test files found[^\n]*/i, ''))
        ) {
          log(
            `- ${c.label}: the runner's own config leaves these files out, skipped (\`${c.command}\`)`,
          );
          return;
        }
        if (looksMissing(out, r.exitCode)) {
          log(`- ${c.label}: not installed, skipped (\`${c.command}\`)`);
          return;
        }
        if (r.exitCode === 0) {
          log(`✓ ${c.label}  ${secs}s`);
          return;
        }
        passed = false;
        const failures = extractFailures(out, { root: env.cwd });
        const body = failures.length
          ? formatFailures(failures, { perFile: 4, total: 15 })
          : tail(out, 12).join('\n');
        log(
          `✗ ${c.label}: ${failures.length ? countLine(failures) : 'failed'}  ${secs}s\n${body
            .split('\n')
            .map((l) => `    ${l}`)
            .join('\n')}`,
        );
        failedReports.push(
          `## ${c.label} (\`${c.command}\`)\n\n\`\`\`\n${failures.length ? formatFailures(failures, { perFile: 20, total: 200 }) : tail(out, 60).join('\n')}\n\`\`\`\n`,
        );
      });
    }
    if (failedReports.length) {
      for (const f of reportFiles(
        'affected-tests',
        `# Affected test failures\n\n${failedReports.join('\n')}`,
      ))
        await fs.write(f.path, f.content);
      abort(`Affected tests failed. Details: .reflex/out/affected-tests.md`);
    }
    return { ...result, passed };
  },
});
