import { canonicalCommand, quoteArg } from '@reflex/core/bash';
import type { Episode } from '@reflex/core/ir';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildPlan, stopOnFailure } from '../src/generalize.ts';
import type { Template } from '../src/plan.ts';
import { segment } from '../src/segment.ts';
import { synthesize } from '../src/synth.ts';
import { align, antiUnify, compileCluster, tokenize } from '../src/unify.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

const fill = (t: Template, values: Record<string, string>, q: (s: string) => string = (s) => s) =>
  t.map((p) => ('lit' in p ? p.lit : q(values[p.ref]!))).join('');

function episode(session: string, prompt: string, build: (b: SessionBuilder) => void, at = 1000) {
  const b = new SessionBuilder(session);
  b.prompt(prompt);
  build(b);
  b.stop('Done.');
  const ep = segment(b.lines, { root: ROOT })[0]!;
  return { ...ep, startedAt: at };
}

describe('chores with values inside other text', () => {
  const compiled = (runs: Episode[]) => {
    const r = compileCluster(runs);
    if (!r.ok) throw new Error(r.reason);
    return { plan: r.plan, source: synthesize(r.plan) };
  };

  it('asks for a moved page once and works out its folder and address', () => {
    const move = (s: string, from: string, to: string) =>
      episode(s, `move docs/${from}.md to docs/${to}.md and add a redirect`, (b) => {
        b.bash(`mkdir -p docs/${to.split('/')[0]} && git mv docs/${from}.md docs/${to}.md`);
        b.bash(`echo '/${from} /${to} 301' >> _redirects`);
      });
    const { plan } = compiled([
      move('s1', 'setup', 'guides/setup'),
      move('s2', 'api', 'reference/api'),
    ]);
    const params = plan.bindings.filter((b) => b.kind === 'param').map((b) => b.value);
    expect(params.sort()).toEqual(['docs/guides/setup.md', 'docs/setup.md']);
  });

  it('writes values into code so that a quote cannot end the string', () => {
    const add = (s: string, key: string, text: string) =>
      episode(s, `add the translation key ${key} with the text ${text}`, (b) => {
        b.bash(
          `for l in en es; do node -e "const fs=require('fs');const p='l/$l.json';const j=JSON.parse(fs.readFileSync(p));j['${key}']='${text}';fs.writeFileSync(p,JSON.stringify(j))"; done`,
        );
      });
    const { plan, source } = compiled([add('s1', 'cancel', 'Cancel'), add('s2', 'save', 'Save')]);
    expect(plan.effects).not.toContain('unknown');
    expect(source.match(/\$\{inCode\(params\.\w+\)\}/g)).toHaveLength(2);
  });

  it('does not escape values in a text file written next to code', () => {
    const add = (s: string, key: string) =>
      episode(s, `add the key ${key}`, (b) => {
        b.bash(
          `cat >> keys.txt <<'EOF'\n${key}\nEOF\nnode -e "require('fs').writeFileSync('done','1')"`,
        );
      });
    expect(compiled([add('s1', 'cancel-all'), add('s2', 'save-all')]).source).not.toContain(
      'inCode',
    );
  });

  it('reads a nested JSON value with code that parses', () => {
    const file = JSON.stringify({ nav: { 'sign-in': ['Ajustes-1'], settings: 'Ajustes-2' } });
    const b = new SessionBuilder('nested');
    b.prompt('add orders after the settings');
    b.read('es.json', file);
    b.edit('es.json', '"Ajustes-2"', '"Ajustes-2", "orders": "x"');
    b.edit('es.json', '"Ajustes-1"', '"Ajustes-1", "y"');
    b.stop('Done.');
    const plan = buildPlan(segment(b.lines, { root: ROOT })[0]!);
    if (!plan.ok) throw new Error(plan.reason);
    const source = synthesize(plan.plan);
    expect(source).toContain('?.nav?.settings,');
    expect(source).toContain("?.nav?.['sign-in']?.[0],");
  });

  it('stops a step when its program fails, and only then', () => {
    for (const [from, to] of [
      ["node -e 'a;b'; git diff", "node -e 'a;b' || exit 1; git diff"],
      ['cd src && sed -i s/a/b/ x\ncat x', 'cd src && sed -i s/a/b/ x || exit 1\ncat x'],
      ['for f in *; do node -e 1 "$f"; done', 'for f in *; do node -e 1 "$f" || exit 1; done'],
    ])
      expect(stopOnFailure(from!)).toBe(to);
    for (const same of [
      'node -e 1 && git diff',
      '[ -f x ] && sed -i s/a/b/ x; ls',
      'sed -i s/a/b/ x || true; ls',
      'rm x; ls',
      'node -e 1 & ls',
      "python3 - <<'EOF'\n1\nEOF\nls",
    ])
      expect(stopOnFailure(same)).toBe(same);
  });

  it('puts a value at the start of a PowerShell string', () => {
    const add = (s: string, from: string, to: string) =>
      episode(s, `redirect ${from} to ${to}`, (b) => {
        b.tool('PowerShell', { command: `Add-Content _redirects "${from} ${to} 301"` });
      });
    const { source } = compiled([
      add('s1', '/setup', '/guides/setup'),
      add('s2', '/api', '/v2/api'),
    ]);
    expect(source).toMatch(/ps\.raw\(`Add-Content _redirects '\$\{.*\} \$\{.*\} 301'`\)/);
  });
});

describe('alignment and anti-unification', () => {
  it('aligns sequences with gaps', () => {
    expect(align(['a', 'b', 'c'], ['a', 'c'])).toEqual([
      [0, 0],
      [1, null],
      [2, 1],
    ]);
  });

  it('finds the words that differ', () => {
    expect(antiUnify(['git tag v2.3.0 now', 'git tag v2.4.1 now']).holes).toEqual([
      { values: ['v2.3.0', 'v2.4.1'] },
    ]);
    expect(antiUnify(['same', 'same'])).toEqual({ holes: [], same: true });
    expect(antiUnify(['a b c', 'a x c', 'a y c']).holes).toEqual([{ values: ['b', 'x', 'y'] }]);
    expect(tokenize('git push origin "v1"')).toEqual([
      'git',
      ' ',
      'push',
      ' ',
      'origin',
      ' ',
      '"',
      'v1',
      '"',
    ]);
  });

  it('property: a template inferred from two runs reproduces both (1,000 cases)', () => {
    const word = fc.stringMatching(/^[a-z][a-z0-9]{2,7}$/);
    const value = fc.stringMatching(/^[A-Z][a-z0-9]{2,6}[0-9]$/);
    fc.assert(
      fc.property(
        fc.array(word, { minLength: 1, maxLength: 4 }),
        fc.uniqueArray(value, { minLength: 2, maxLength: 2 }),
        fc.uniqueArray(value, { minLength: 2, maxLength: 2 }),
        fc.boolean(),
        (fixed, [a1, a2], [b1, b2], twoSteps) => {
          if (new Set([a1, a2, b1, b2]).size < 4) return;
          const run = (session: string, x: string, y: string) =>
            episode(session, `please process ${x} with ${y}`, (b) => {
              b.bash(`tool ${fixed.join(' ')} ${x} --with ${y}`);
              if (twoSteps) b.write(`out/${x}.txt`, `${fixed[0]} for ${y}\n`);
            });
          const e1 = run('s1', a1!, a2!);
          const e2 = run('s2', b1!, b2!);
          const r = compileCluster([e1, e2]);
          if (!r.ok) throw new Error(r.reason);
          expect(r.plan.bindings.filter((b) => b.kind === 'param')).toHaveLength(2);
          for (const ce of r.episodes) {
            const original = ce.episode.actions.filter((a) => a.pruned === null);
            const sh = r.plan.steps.find((s) => s.kind === 'sh')!;
            if (sh.kind !== 'sh') throw new Error('expected sh');
            expect(canonicalCommand(fill(sh.template, ce.values, quoteArg))).toBe(
              canonicalCommand(String(original[0]!.args.command)),
            );
            if (twoSteps) {
              const w = r.plan.steps.find((s) => s.kind === 'write')!;
              if (w.kind !== 'write') throw new Error('expected write');
              expect(fill(w.path, ce.values)).toBe(original[1]!.args.path);
              expect(fill(w.content, ce.values)).toBe(original[1]!.args.content);
            }
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe('repeat compilation on fixture pairs', () => {
  it('a release tag done twice gives one tag param', () => {
    const r = compileCluster([
      episode(
        'a',
        'tag v2.3.0 and push it',
        (b) => b.bash('git tag v2.3.0').bash('git push origin v2.3.0'),
        1000,
      ),
      episode(
        'b',
        'create tag v2.4.1 and push the tag',
        (b) => b.bash('git tag v2.4.1').bash('git push origin v2.4.1'),
        2000,
      ),
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.episodes.map((e) => e.params)).toEqual([{ tag: 'v2.4.1' }, { tag: 'v2.3.0' }]);
    expect(r.source).toContain('sh`git tag ${params.tag}`');
  });

  it('a branch name built around a typed issue id becomes a param inside the word', () => {
    const r = compileCluster([
      episode(
        'a',
        'start a branch for issue-281',
        (b) => b.bash('git checkout main').bash('git checkout -b feat/issue-281'),
        1000,
      ),
      episode(
        'b',
        'create a feature branch issue-938',
        (b) => b.bash('git checkout main').bash('git checkout -b feat/issue-938'),
        2000,
      ),
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.source).toContain('sh`git checkout -b feat/${params.branch}`');
    expect(r.episodes.map((e) => e.params)).toEqual([
      { branch: 'issue-938' },
      { branch: 'issue-281' },
    ]);
  });

  it('a value pulled from earlier output in every run becomes derived, not a param', () => {
    const run = (s: string, from: string, at: number) =>
      episode(
        s,
        'bump the patch version',
        (b) => b.read('package.json', `{"name":"x","version":"${from}"}`).bash(`git tag v${from}`),
        at,
      );
    const r = compileCluster([run('a', '1.4.2', 1000), run('b', '2.0.7', 2000)]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.bindings.map((b) => b.kind)).toEqual(['derived']);
    expect(r.source).toContain('pick(JSON.parse(packageJsonText)?.version');
    expect(r.episodes[0]!.params).toEqual({});
  });

  it('a typed value repeated identically stays a param with that default', () => {
    const run = (s: string, at: number) =>
      episode(
        s,
        'bump the version with npm version minor',
        (b) => b.bash('npm version minor --no-git-tag-version', 'v1.1.0'),
        at,
      );
    const r = compileCluster([run('a', 1000), run('b', 2000)]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.source).toContain("bump: z.enum(['patch', 'minor', 'major']).default('minor')");
  });

  it('prose that differs every run becomes an AI hole fed by the step it came from', () => {
    const run = (s: string, since: string, commits: string, at: number) =>
      episode(
        s,
        `weekly report since ${since}`,
        (b) =>
          b.bash(`git log ${since}..HEAD --oneline`, commits).write(
            'reports/weekly.md',
            `# Weekly report\n\n${commits
              .split('\n')
              .map((c) => `- ${c.slice(8)}`)
              .join('\n')}\n`,
          ),
        at,
      );
    const r = compileCluster([
      run('a', 'v1.0.0', 'a1b2c3d feat: dark-mode toggle\ne4f5a6b fix: login-redirect loop', 1000),
      run(
        'b',
        'v1.1.0',
        '9f8e7d6 feat: export-to-csv button\n1a2b3c4 fix: timezone-offset bug',
        2000,
      ),
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.bindings.map((b) => b.kind).sort()).toEqual(['judgment', 'param']);
    expect(r.source).toContain('hole.write(');
    expect(r.episodes[1]!.cassette.holes[0]!.answer).toContain('dark-mode toggle');
  });

  it('runs whose steps cannot be lined up are left out, or refused if nothing matches', () => {
    const tag = (s: string, v: string, at: number) =>
      episode(
        s,
        `tag ${v} and push it`,
        (b) => b.bash(`git tag ${v}`).bash(`git push origin ${v}`),
        at,
      );
    // Neither run's steps contain the other's, so no branch can explain the difference.
    const odd = episode(
      'c',
      'tag v9.0.0 and test it',
      (b) => b.bash('git tag v9.0.0').bash('npm test'),
      3000,
    );
    const r = compileCluster([tag('a', 'v1.0.0', 1000), tag('b', 'v1.1.0', 2000), odd]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.excluded.map((e) => e.sessionId)).toEqual(['c']);
    expect(r.notes.join()).toMatch(/1 run\(s\) took different steps/);
    const refused = compileCluster([tag('a', 'v1.0.0', 1000), odd]);
    expect(refused).toEqual({
      ok: false,
      reason: expect.stringMatching(/did different steps/),
      cause: 'different-steps',
      step: 'git push origin v1.0.0 (only some of the runs did this)',
    });
    expect(compileCluster([odd])).toEqual({
      ok: false,
      reason: expect.stringMatching(/at least two/),
      cause: 'one-run',
    });
  });
});

describe('values inside heredoc bodies', () => {
  const append = (session: string, name: string, delim: string) =>
    episode(session, `add a test for the ${name} route`, (b) => {
      b.bash(
        `cat >> test/routes.test.js <<${delim}\n\ntest('GET /${name} answers', () => {\n  assert.ok(call('/${name}'));\n});\n${delim.replace(/'/g, '')}`,
      );
    });

  it('a quoted heredoc body takes the value as plain text (sh.raw)', () => {
    const r = compileCluster([append('h1', 'health', "'EOF'"), append('h2', 'version', "'EOF'")]);
    if (!r.ok) throw new Error(r.reason);
    const step = r.plan.steps.find((s) => s.kind === 'sh');
    if (step?.kind !== 'sh') throw new Error('no sh step');
    expect(step.template.filter((p) => 'ref' in p && p.raw)).toHaveLength(2);
    const name = r.plan.bindings.find((b) => b.kind === 'param')!.name;
    const code = synthesize(r.plan);
    expect(code).toContain("sh.raw(`cat >> test/routes.test.js <<'EOF'");
    expect(code).toContain(`call('/\${String(params.${name})}')`);
  });

  it('an unquoted heredoc (which expands $) stays literal, and verification decides', () => {
    const r = compileCluster([append('u1', 'health', 'EOF'), append('u2', 'version', 'EOF')]);
    const step = r.ok ? r.plan.steps.find((s) => s.kind === 'sh') : undefined;
    if (step?.kind === 'sh') expect(step.template.every((p) => 'lit' in p)).toBe(true);
  });
});

describe('command output pasted into a file', () => {
  const report = (session: string, since: string, log: string) =>
    episode(session, `write the commits since ${since} to reports/${since}.md`, (b) => {
      b.bash(`git log --since=${since} --oneline`, `${log}\n`);
      b.write(`reports/${since}.md`, `# Commits since ${since}\n\n${log}\n`);
    });

  it('is that output plus fixed text, not text written fresh', () => {
    const r = compileCluster([
      report('r1', '2026-11-01', 'a1b2c3d feat: add search\n9f8e7d6 fix: paginate'),
      report('r2', '2026-11-15', 'c0ffee1 docs: search guide'),
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.bindings.some((b) => b.kind === 'judgment')).toBe(false);
    const out = r.plan.bindings.find((b) => b.kind === 'derived')!;
    expect(out.derived).toMatchObject({ how: { type: 'trim' } });
    const code = synthesize(r.plan);
    expect(code).not.toContain('hole.');
    expect(code).toContain(`pick(gitLog.stdout.trim()`);
  });
});

describe('branch inference', () => {
  const run = (s: string, changed: string, withInstall: boolean, at: number) =>
    episode(
      s,
      'pull and test',
      (b) => {
        b.bash('git pull --ff-only', `Updating 1a2b..3c4d\n ${changed} | 2 +-\n 1 file changed`);
        if (withInstall) b.bash('npm install', 'added 3 packages');
        b.bash('npm test', 'Tests 12 passed');
      },
      at,
    );

  it('runs npm install only when package.json changed', () => {
    const r = compileCluster([
      run('a', 'src/app.ts', false, 1000),
      run('b', 'package.json', true, 2000),
      run('c', 'package.json', true, 3000),
      run('d', 'README.md', false, 4000),
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.excluded).toEqual([]);
    expect(r.source).toContain("if (gitPull.stdout.includes('package.json')) {");
    expect(r.source).toMatch(
      /if \(gitPull\.stdout\.includes\('package\.json'\)\) \{\n {6}await step\('run npm install'/,
    );
    expect(r.notes.join()).toMatch(/1 step\(s\) ran in only some runs/);
  });

  it('asks Claude when nothing in the output separates the runs', () => {
    const r = compileCluster([
      run('a', 'src/app.ts', false, 1000),
      run('b', 'src/app.ts', true, 2000),
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.source).toContain(
      "if ((await hole.judge('Should this run do: run npm install?', {})).answer) {",
    );
    const answers = r.episodes.map(
      (e) => e.cassette.holes.find((h) => h.name.startsWith('Should'))?.answer,
    );
    expect(answers).toEqual([
      { answer: true, reason: 'as recorded' },
      { answer: false, reason: 'as recorded' },
    ]);
  });
});
