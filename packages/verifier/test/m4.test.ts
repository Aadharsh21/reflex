import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { type CompileResult, compileEpisode } from '@reflex/compiler/compile';
import type { Episode } from '@reflex/core/ir';
import type { LlmBackend } from '@reflex/llm';
import { type DefinedReflex, isDefinedReflex } from '@reflex/runtime';
import { afterAll, describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';
import { verify } from '../src/verify.ts';
import { type RecordedStep, recordTask } from './record.ts';

const GENERATED = fileURLToPath(new URL('./.generated/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
rmSync(GENERATED, { recursive: true, force: true });
mkdirSync(GENERATED, { recursive: true });

const repos: { cleanup: () => void }[] = [];
afterAll(() => {
  for (const r of repos) r.cleanup();
});

/** A fixture repo with a little history after the v1.0.0 tag and a component to copy. */
function repo() {
  const r = fixtureRepo();
  repos.push(r);
  mkdirSync(join(r.dir, 'src'));
  writeFileSync(
    join(r.dir, 'src', 'Button.tsx'),
    'export function Button() {\n  return <button className="button">Button</button>;\n}\n',
  );
  git(r.dir, 'add', '-A');
  git(r.dir, 'commit', '-q', '-m', 'feat: add dark-mode toggle');
  writeFileSync(join(r.dir, 'index.js'), 'export const x = 2;\n');
  git(r.dir, 'commit', '-q', '-am', 'fix: login redirect loop');
  return r;
}

let fileCounter = 0;
async function load(source: string, label: string): Promise<DefinedReflex> {
  const file = join(GENERATED, `${label}-${fileCounter++}.ts`);
  writeFileSync(file, source);
  const mod = (await import(pathToFileURL(file).href)) as { default: unknown };
  if (!isDefinedReflex(mod.default)) throw new Error('not a reflex');
  return mod.default;
}

async function check(
  ep: Episode,
  compiled: Extract<CompileResult, { ok: true }>,
  source = compiled.source,
  label = compiled.plan.name,
) {
  const candidate = await load(source, label);
  const reference = await load(compiled.literalSource, `${label}-literal`);
  return verify({
    candidate,
    reference,
    params: compiled.params,
    cassette: compiled.cassette,
    root: ep.repo.root,
    head: ep.repo.head,
  });
}

interface Task {
  name: string;
  prompt: string;
  steps: RecordedStep[];
  final?: string;
  /** Parameter names and recorded values a person would pick. */
  expectParams: Record<string, unknown>;
}

const today = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

const TASKS: Task[] = [
  {
    name: 'version bump',
    prompt: 'bump the version with npm version minor',
    steps: [
      { bash: 'npm version minor --no-git-tag-version', description: 'Bump the minor version' },
    ],
    expectParams: { bump: 'minor' },
  },
  {
    name: 'tag and push',
    prompt: 'tag v2.3.0 and push the tag',
    steps: [
      { bash: 'git tag v2.3.0', description: 'Create the tag' },
      { bash: 'git push origin v2.3.0', description: 'Push the tag' },
    ],
    expectParams: { tag: 'v2.3.0' },
  },
  {
    name: 'weekly report',
    prompt: 'write a weekly report of commits since v1.0.0 to reports/weekly.md',
    steps: [
      {
        bash: 'git log v1.0.0..HEAD --pretty=format:"%h %s"',
        description: 'List commits since the tag',
      },
      {
        write: 'reports/weekly.md',
        content:
          '# Weekly report\n\n## Features\n- add dark-mode toggle\n\n## Fixes\n- login redirect loop\n',
      },
    ],
    expectParams: { since: 'v1.0.0', outputPath: 'reports/weekly.md' },
  },
  {
    name: 'scaffold component',
    prompt: 'add a Card component like the Button one',
    steps: [
      { read: 'src/Button.tsx' },
      {
        write: 'src/Card.tsx',
        content: 'export function Card() {\n  return <div className="card">Card</div>;\n}\n',
      },
    ],
    expectParams: { componentName: 'Card' },
  },
  {
    name: 'changelog entry',
    prompt: 'add a changelog entry for version 1.0.1',
    steps: [
      { read: 'package.json' },
      {
        edit: 'CHANGELOG.md',
        old: '# Changelog\n',
        new: `# Changelog\n\n## 1.0.1 (${today})\n\n- Maintenance release\n`,
      },
    ],
    expectParams: { version: '1.0.1' },
  },
];

const results = new Map<string, { ep: Episode; compiled: CompileResult }>();

describe('M4: compile and verify tasks recorded once', () => {
  it.each(TASKS)('$name', async (task) => {
    const r = repo();
    const ep = recordTask(r.dir, task.prompt, task.steps, task.final);
    const compiled = await compileEpisode(ep);
    results.set(task.name, { ep, compiled });
    expect(compiled.ok, compiled.ok ? '' : compiled.reason).toBe(true);
  });

  it('produces runnable, verified scripts with sensible params for at least 4 of 5', async () => {
    const report: string[] = [];
    let good = 0;
    for (const task of TASKS) {
      const r = results.get(task.name)!;
      if (!r.compiled.ok) {
        report.push(`${task.name}: refused (${r.compiled.reason})`);
        continue;
      }
      const verdict = await check(r.ep, r.compiled);
      const sorted = (o: Record<string, unknown>) =>
        JSON.stringify(Object.fromEntries(Object.entries(o).sort()));
      const paramsOk = sorted(r.compiled.params) === sorted(task.expectParams);
      if (verdict.status === 'verified' && paramsOk) good++;
      report.push(
        `${task.name}: ${verdict.summary}; params ${JSON.stringify(r.compiled.params)}${verdict.mismatches.length ? `; ${verdict.mismatches.join(' | ')}` : ''}`,
      );
    }
    if (process.env.REFLEX_PRINT_METRICS)
      console.log(`M4 fixture tasks: ${good}/5\n${report.join('\n')}`);
    expect(good, report.join('\n')).toBeGreaterThanOrEqual(4);
  }, 120_000);

  it('generated scripts type-check and pass lint', () => {
    for (const r of results.values())
      if (r.compiled.ok)
        writeFileSync(join(GENERATED, `check-${r.compiled.plan.name}.ts`), r.compiled.source);
    writeFileSync(
      join(GENERATED, 'tsconfig.json'),
      JSON.stringify({ extends: '../../../../tsconfig.base.json', include: ['check-*.ts'] }),
    );
    const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const res = (() => {
      try {
        return execFileSync(process.execPath, [tsc, '-p', join(GENERATED, 'tsconfig.json')], {
          encoding: 'utf8',
        });
      } catch (e) {
        return String((e as { stdout?: string }).stdout ?? e);
      }
    })();
    expect(res).toBe('');
    const biome = join(ROOT, 'node_modules', '@biomejs', 'biome', 'bin', 'biome');
    const lint = spawnSync(
      process.execPath,
      [biome, 'lint', '--vcs-enabled=false', '--max-diagnostics=20', join(GENERATED)],
      { encoding: 'utf8', cwd: ROOT },
    );
    expect(lint.status, `${lint.stdout}${lint.stderr}`).toBe(0);
  }, 120_000);

  it('reads like a person wrote it: named steps, descriptions, typed params', () => {
    const r = results.get('tag and push')!;
    if (!r.compiled.ok) throw new Error('not compiled');
    const src = r.compiled.source;
    expect(src).toContain("step('Create the tag', () => sh`git tag ${params.tag}`)");
    expect(src).toContain("step.external('Push the tag', () => sh`git push origin ${params.tag}`)");
    expect(src).toContain("effects: ['read', 'local-write', 'external']");
    expect(src).toContain('tag: z.string().min(1)');
  });

  it('turns prose written from earlier output into an AI hole', () => {
    const r = results.get('weekly report')!;
    if (!r.compiled.ok) throw new Error('not compiled');
    expect(r.compiled.source).toContain("hole.write('content of reports/weekly.md'");
    expect(r.compiled.plan.bindings.some((b) => b.kind === 'judgment')).toBe(true);
  });
});

describe('M4: the verifier rejects broken scripts', () => {
  const mutate = async (task: string, change: (src: string) => string) => {
    const r = results.get(task)!;
    if (!r.compiled.ok) throw new Error('not compiled');
    const broken = change(r.compiled.source);
    expect(broken).not.toBe(r.compiled.source);
    return check(r.ep, r.compiled, broken, `${r.compiled.plan.name}-broken`);
  };

  it('wrong command', async () => {
    const v = await mutate('tag and push', (s) =>
      s.replace('sh`git tag ${params.tag}`', 'sh`git tag -f ${params.tag}`'),
    );
    expect(v.status).toBe('rejected');
    expect(v.mismatches.join('\n')).toMatch(/step 1 differs/);
  });

  it('wrong file', async () => {
    const v = await mutate('changelog entry', (s) =>
      s.replace("fs.edit('CHANGELOG.md'", "fs.edit('package.json'"),
    );
    expect(v.status).not.toBe('verified');
  });

  it('wrong file contents', async () => {
    const v = await mutate('scaffold component', (s) => s.replace('className=', 'class='));
    expect(v.status).toBe('rejected');
    expect(v.mismatches.join('\n')).toMatch(/file src\/Card\.tsx differs/);
  });

  it('missing step', async () => {
    const v = await mutate('tag and push', (s) =>
      s.replace(/\n\n {4}await step\.external\('Push the tag'.*\n/, '\n'),
    );
    expect(v.status).toBe('rejected');
    expect(v.mismatches.join('\n')).toMatch(/missing step: sh git push origin v2\.3\.0/);
  });

  it('never executes external effects while verifying', async () => {
    const r = results.get('tag and push')!;
    if (!r.compiled.ok) throw new Error('not compiled');
    const remote = git(r.ep.repo.root, 'remote', 'get-url', 'origin');
    const tagsBefore = git(remote, 'tag');
    const v = await check(r.ep, r.compiled);
    expect(v.externalExecuted).toBe(0);
    expect(git(remote, 'tag')).toBe(tagsBefore);
    // The sandbox had its own refs: verifying did not add tags to the real repo either.
    expect(git(r.ep.repo.root, 'tag', '--list', 'v2.3.0-verify')).toBe('');
  });
});

describe('M4: refusal and naming', () => {
  it('refuses an open-ended code review', async () => {
    const r = repo();
    const ep = recordTask(
      r.dir,
      'review the code in src for problems',
      [{ read: 'src/Button.tsx' }, { bash: 'git log --oneline -n 5' }],
      'Here is my review. The Button component hard-codes its label, has no type for props, and the class name does not match the design system naming. I would also add a test, export a props type, and make the label a child so it can be reused across the app. Overall the code is small and readable, but these changes would make it easier to maintain as it grows.',
    );
    const c = await compileEpisode(ep);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.reason).toMatch(/mostly judgment/);
  });

  it('uses Claude only to propose names, and checks every proposal', async () => {
    const r = repo();
    const ep = recordTask(r.dir, 'tag v2.3.0 and push the tag', [
      { bash: 'git tag v2.3.0' },
      { bash: 'git push origin v2.3.0' },
    ]);
    const calls: string[] = [];
    const fake: LlmBackend = async (req) => {
      calls.push(req.prompt);
      return {
        text: '',
        structured: {
          scriptName: 'tag-and-push',
          description: 'Create a git tag and push it to origin',
          params: [
            {
              id: 'b1',
              name: 'releaseTag',
              description: 'Tag to create, like v2.3.0',
              required: true,
            },
            { id: 'b99', name: 'bogus', description: '', required: true },
          ],
        },
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0,
        },
      };
    };
    const c = await compileEpisode(ep, { llm: fake });
    if (!c.ok) throw new Error(c.reason);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('<data label="recorded task">');
    expect(c.plan.name).toBe('tag-and-push');
    expect(c.params).toEqual({ releaseTag: 'v2.3.0' });
    expect(c.source).toContain(".describe('Tag to create, like v2.3.0')");

    const bad: LlmBackend = async () => ({
      text: '',
      structured: {
        scriptName: 'Bad Name!',
        description: 'x\ny',
        params: [{ id: 'b1', name: 'params', description: 'd', required: true }],
      },
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
      },
    });
    const c2 = await compileEpisode(ep, { llm: bad });
    if (!c2.ok) throw new Error(c2.reason);
    expect(c2.plan.name).not.toBe('Bad Name!');
    expect(c2.params).toEqual({ tag: 'v2.3.0' });
    expect(c2.notes.join()).toMatch(/ignored proposed name "params"/);

    const failing: LlmBackend = async () => {
      throw new Error('Not logged in');
    };
    const c3 = await compileEpisode(ep, { llm: failing });
    expect(c3.ok && c3.notes.join()).toMatch(/Claude naming failed: Not logged in/);
  });
});
