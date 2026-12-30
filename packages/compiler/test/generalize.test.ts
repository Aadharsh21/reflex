import { canonicalCommand, quoteArg } from '@reflex/core/bash';
import { parsePowerShell, quotePs } from '@reflex/core/powershell';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compileEpisode } from '../src/compile.ts';
import {
  applyExtraction,
  buildPlan,
  bumpVersion,
  learnExtraction,
  ownWords,
  promptCandidates,
  shellTemplate,
  substitute,
} from '../src/generalize.ts';
import type { Binding, Template } from '../src/plan.ts';
import { segment } from '../src/segment.ts';
import { synthesize } from '../src/synth.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

const bind = (id: string, value: string): Binding => ({
  id,
  value,
  kind: 'param',
  name: id,
  param: { type: 'string', required: true, description: '' },
});
const fill = (t: Template, bindings: Binding[], q = (s: string) => s) =>
  t.map((p) => ('lit' in p ? p.lit : q(bindings.find((b) => b.id === p.ref)!.value))).join('');

describe('parts of a typed path', () => {
  it('follow the path in a task saved from one run', () => {
    const b = new SessionBuilder();
    b.prompt('move docs/faq.md to docs/help/faq.md and add a redirect');
    b.bash('mkdir -p docs/help && git mv docs/faq.md docs/help/faq.md');
    b.bash("echo '/docs/faq /docs/help/faq 301' >> _redirects");
    b.stop('Done.');
    const r = buildPlan(segment(b.lines, { root: ROOT })[0]!);
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.bindings.filter((x) => x.kind === 'param')).toHaveLength(2);
    const source = synthesize(r.plan);
    expect(source).not.toMatch(/sh`[^`]*faq/);
    expect(source).not.toMatch(/mkdir -p docs/);
  });
});

describe('substitution (property-based)', () => {
  it('filling a template with the recorded values gives back the original text', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 60 }),
        fc.array(fc.string({ minLength: 1, maxLength: 8 }), { maxLength: 4 }),
        (text, values) => {
          const bindings = values.map((v, i) => bind(`b${i}`, v));
          expect(fill(substitute(text, bindings), bindings)).toBe(text);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('a shell template filled with quoted values is the same command', () => {
    const word = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,10}$/);
    fc.assert(
      fc.property(fc.array(word, { minLength: 2, maxLength: 6 }), fc.nat(), (words, pick) => {
        const value = words[pick % words.length]!;
        const command = words.map((w) => quoteArg(w)).join(' ');
        const bindings = [bind('b1', value)];
        const t = shellTemplate(command, bindings);
        expect(canonicalCommand(fill(t, bindings, quoteArg))).toBe(canonicalCommand(command));
      }),
      { numRuns: 1000 },
    );
  });

  it('a learned extraction always finds the recorded value again', () => {
    const value = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9.]{1,12}$/);
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }),
        value,
        fc.string({ maxLength: 40 }),
        (before, v, after) => {
          const out = `${before} ${v}\n${after}`;
          const how = learnExtraction(out, v);
          if (how) expect(applyExtraction(how, out)).toBe(v);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('respects word boundaries', () => {
    const b = [bind('b1', '1.0')];
    expect(substitute('v1.0 and 11.0 and 1.0.1', b)).toEqual([
      { lit: 'v' },
      { ref: 'b1' },
      { lit: ' and 11.0 and 1.0.1' },
    ]);
    expect(substitute('Card cardboard Card', [bind('b1', 'Card')])).toEqual([
      { ref: 'b1' },
      { lit: ' cardboard ' },
      { ref: 'b1' },
    ]);
  });

  it('reads a backslash escape as a boundary (`\\bgetUser\\b` in a sed or grep pattern)', () => {
    const b = [bind('b1', 'getUser')];
    expect(substitute("sed -i 's/\\bgetUser\\b/x/g' a.js", b)).toEqual([
      { lit: "sed -i 's/\\b" },
      { ref: 'b1' },
      { lit: "\\b/x/g' a.js" },
    ]);
    // A letter with no backslash before it is still part of the word.
    expect(substitute('bgetUser', b)).toEqual([{ lit: 'bgetUser' }]);
  });
});

describe('extractions', () => {
  it('lists log lines with a date column left out', async () => {
    // Regression (third live eval): `git log --format='%h %ad %s (%an)'` written as
    // `- <hash> <subject> (<author>)`, followed by `---` and a longer log.
    const { learnLines, listLines } = await import('../src/next.ts');
    const out =
      'addfba0 2026-12-06 19:24:36 -0700 eval: after one (Eval Dev)\n67edb09 2026-11-26 12:00:00 +0000 chore: bump deps (Chen Wei)\n---\naddfba0 2026-12-06 19:24:36 -0700 eval: after one (Eval Dev)\n67edb09 2026-11-26 12:00:00 +0000 chore: bump deps (Chen Wei)\n2117eb1 2026-10-01 12:00:00 +0000 chore: initial commit (Ana Ruiz)';
    const block = '- addfba0 eval: after one (Eval Dev)\n- 67edb09 chore: bump deps (Chen Wei)';
    const how = learnLines(out, block);
    expect(how).toMatchObject({ type: 'lines', prefix: '- ', until: '---' });
    if (how?.type !== 'lines') throw new Error('no rule');
    expect(listLines(how, '1111111 2026-12-01 10:00:00 +0000 fix: a b (X Y)\n---\nmore')).toBe(
      '- 1111111 fix: a b (X Y)',
    );
  });

  it('learns JSON paths, regexes and trimmed output', () => {
    expect(learnExtraction('{"name":"x","version":"1.4.2"}', '1.4.2')).toEqual({
      type: 'json',
      path: ['version'],
    });
    expect(learnExtraction('v1.4.2\n', 'v1.4.2')).toEqual({ type: 'trim' });
    const how = learnExtraction('Tagged release-42 at abc\nother', 'release-42')!;
    expect(how.type).toBe('regex');
    expect(applyExtraction(how, 'Tagged release-43 at abc\nother')).toBe('release-43');
    expect(learnExtraction('nothing here', 'x9')).toBeNull();
    expect(applyExtraction({ type: 'json', path: ['a'] }, 'not json')).toBeNull();
    expect(applyExtraction({ type: 'trim' }, '  ')).toBeNull();
  });

  it('bumps versions', () => {
    expect(bumpVersion('1.4.2', 'patch')).toBe('1.4.3');
    expect(bumpVersion('v1.4.2', 'minor')).toBe('v1.5.0');
    expect(bumpVersion('1.4.2', 'major')).toBe('2.0.0');
  });

  it('finds parameter candidates in prompts', () => {
    const c = promptCandidates(['tag v2.3.0 and push it, message "ship it now"']);
    expect(c).toEqual(expect.arrayContaining(['v2.3.0', 'ship it now', 'message']));
    expect(c).not.toContain('and');
  });
});

describe('plans and synthesis', () => {
  const plan = (b: SessionBuilder) => buildPlan(segment(b.lines, { root: ROOT })[0]!);

  it('anchors an insertion on the line, not on the blank line after it', () => {
    // Regression (third live eval): an edit of `# Changelog\n\n` failed on a changelog that was
    // just `# Changelog\n`. Inserting `X\n\n` after `\n\n` is the same as `\nX\n` after `\n`.
    const p = plan(
      new SessionBuilder()
        .prompt('add a v0.3.0 section to CHANGELOG.md')
        .read('CHANGELOG.md', '# Changelog\n\n## v0.2.0\n\n- a\n')
        .edit('CHANGELOG.md', '# Changelog\n\n', '# Changelog\n\n## v0.3.0\n\n- b\n\n')
        .stop(),
    );
    if (!p.ok) throw new Error(p.reason);
    const edit = p.plan.steps.find((s) => s.kind === 'edit');
    if (edit?.kind !== 'edit') throw new Error('no edit step');
    const text = (t: Template) =>
      t
        .map((x) => ('ref' in x ? p.plan.bindings.find((b) => b.id === x.ref)?.value : x.lit))
        .join('');
    expect(text(edit.hunks[0]!.old)).toBe('# Changelog\n');
    expect(text(edit.hunks[0]!.new)).toBe('# Changelog\n\n## v0.3.0\n\n- b\n');
  });

  it('keeps a word every run wrote literal when one run never read it anywhere', () => {
    // Regression (third live eval, sql-migration): one run read an older migration and the
    // script pulled COLUMN out of that file, which the other run never had.
    const run = (s: SessionBuilder) => segment(s.stop().lines, { root: ROOT })[0]!;
    const withRead = run(
      new SessionBuilder()
        .prompt('add a title TEXT column to the posts table')
        .read('migrations/0002_add_email.sql', 'ALTER TABLE users ADD COLUMN email TEXT;\n')
        .write('migrations/0003_add_title.sql', 'ALTER TABLE posts ADD COLUMN title TEXT;\n'),
    );
    const without = run(
      new SessionBuilder()
        .prompt('add a email TEXT column to the users table')
        .read('migrations/0001_init.sql', 'CREATE TABLE users (id INTEGER PRIMARY KEY);\n')
        .write('migrations/0002_add_email.sql', 'ALTER TABLE users ADD COLUMN email TEXT;\n'),
    );
    const own = ownWords([withRead, without]);
    expect(own).toContain('COLUMN');
    expect(own).toContain('ALTER'); // both runs wrote it, the second never read it
    expect(own).not.toContain('TABLE'); // both runs read it: may still come from a file
    expect(own).not.toContain('title'); // only one run wrote it
    const p = buildPlan(withRead, { own });
    if (!p.ok) throw new Error(p.reason);
    expect(p.plan.bindings.map((b) => b.value)).not.toContain('COLUMN');
    expect(p.plan.steps.some((s) => s.kind === 'read')).toBe(false);
  });

  it('writes the lines of a file it read sorted and deduplicated, not the recorded text', async () => {
    // Regression (third live eval): Claude read the file and wrote it back sorted with Write,
    // and the script wrote the recorded run's lines into every other file.
    const ep = segment(
      new SessionBuilder()
        .prompt('sort the lines of data/regions.txt alphabetically and remove duplicate lines')
        .read('data/regions.txt', 'west\neast\nnorth\neast\nsouth\ncentral\nwest\n')
        .write('data/regions.txt', 'central\neast\nnorth\nsouth\nwest\n')
        .stop().lines,
      { root: ROOT },
    )[0]!;
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    expect(c.source).not.toContain('central');
    expect(c.source).toContain('sortLines(');
    // The file to sort is a parameter, so it is also the file read.
    expect(c.source).toMatch(/await fs\.read\(params\.\w+\)/);
    const sortLines = (await import('../src/next.ts')).sortLines;
    expect(sortLines('b\na\nb\n', true, false)).toBe('a\nb\n');
    expect(sortLines('b\r\nA\r\na\r\n', false, true)).toBe('A\r\na\r\nb\r\n');
  });

  it('reads the output of a read-only command that exited non-zero', async () => {
    // Regression (third live eval): `git log ...; ls reports` exited 2 because reports/ did not
    // exist yet. Claude Code reported that as a failure with the output in the error text, so the
    // report Claude wrote from it looked made up and became an AI hole.
    const ep = segment(
      new SessionBuilder()
        .prompt('write a report of the commits since 2026-11-01 to reports/2026-11-01.md')
        .bash("git log --since=2026-11-01 --format='%h|%s|%an'; ls reports 2>&1", '', {
          fail: true,
          stderr:
            "Exit code 2\n67edb09|chore: bump dependencies|Chen Wei\n72ad313|fix: escape quotes in CSV|Ben Okafor\nls: cannot access 'reports': No such file or directory",
        })
        .write(
          'reports/2026-11-01.md',
          '# Commits since 2026-11-01\n\n- 67edb09 chore: bump dependencies (Chen Wei)\n- 72ad313 fix: escape quotes in CSV (Ben Okafor)\n',
        )
        .stop().lines,
      { root: ROOT },
    )[0]!;
    expect(ep.actions[0]).toMatchObject({ failed: false, result: { exitCode: 2 } });
    expect(ep.actions[0]!.result.output).toContain('67edb09|chore: bump dependencies|Chen Wei');
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    expect(c.plan.bindings.filter((b) => b.kind === 'judgment')).toEqual([]);
    expect(c.source).not.toContain('Chen Wei');
    expect(c.source).toContain('.nothrow()');
  });

  it('derives a value from an earlier read and bumps it', async () => {
    const b = new SessionBuilder()
      .prompt('bump the patch version in package.json')
      .read('package.json', '{\n  "name": "app",\n  "version": "1.4.2"\n}\n')
      .edit('package.json', '"version": "1.4.2"', '"version": "1.4.3"')
      .stop('Bumped to 1.4.3.');
    const ep = segment(b.lines, { root: ROOT })[0]!;
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    expect(c.source).toContain("const packageJsonText = await fs.read('package.json');");
    expect(c.source).toContain(
      "pick(JSON.parse(packageJsonText)?.version, 'version in package.json')",
    );
    expect(c.source).toContain("bumpVersion(version, 'patch')");
    expect(c.source).toContain('function bumpVersion(');
    expect(c.params).toEqual({});
  });

  it('marks external and unknown commands as external steps', () => {
    const r = plan(
      new SessionBuilder()
        .prompt('deploy')
        .bash('npm run deploy', 'ok')
        .bash('./scripts/notify.sh', 'sent')
        .stop(),
    );
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.steps.every((s) => s.kind === 'sh' && s.external)).toBe(true);
    expect(r.plan.effects).toEqual(['read', 'unknown', 'external']);
  });

  it('logs the output of read-only steps that were the point of the task', () => {
    const r = plan(
      new SessionBuilder()
        .prompt('run the unit tests')
        .bash('git log -n 1 --format=%s', 'fix: login-redirect')
        .stop('Last commit: fix: login-redirect'),
    );
    if (!r.ok) throw new Error(r.reason);
    expect(synthesize(r.plan)).toContain('log(out0.stdout.trim());');
  });

  it('refuses tasks that use tools it cannot replay', () => {
    const r = plan(
      new SessionBuilder()
        .prompt('post the release notes')
        .tool('mcp__slack__send_message', { channel: '#rel', text: 'v1' }, { ok: true })
        .stop(),
    );
    expect(r).toEqual({
      ok: false,
      reason: expect.stringMatching(/MCP tool \(mcp__slack__send_message\)/),
      cause: 'mcp',
      step: 'step 1 of 1, mcp__slack__send_message',
    });
    const empty = plan(new SessionBuilder().prompt('hi').stop('Hello!'));
    expect(empty.ok).toBe(false);
  });

  it('keeps literals in the reference plan', () => {
    const b = new SessionBuilder().prompt('tag v9.0.0').bash('git tag v9.0.0').stop();
    const r = buildPlan(segment(b.lines, { root: ROOT })[0]!, { literal: true });
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.bindings).toEqual([]);
    expect(synthesize(r.plan)).toContain('sh`git tag v9.0.0`');
  });

  it('escapes backticks, dollar braces and backslashes in generated code', () => {
    const b = new SessionBuilder()
      .prompt('write notes')
      .write('notes.txt', 'a `tick` ${x} \\ path')
      .stop();
    const r = plan(b);
    if (!r.ok) throw new Error(r.reason);
    const src = synthesize(r.plan);
    expect(src).toContain("fs.write('notes.txt', 'a `tick` ${x} \\\\ path')");
    const sh = plan(
      new SessionBuilder().prompt('echo').bash('echo `date` "${HOME}" \\\\x > out.txt', '').stop(),
    );
    if (!sh.ok) throw new Error(sh.reason);
    expect(synthesize(sh.plan)).toContain('sh`echo \\`date\\` "\\${HOME}" \\\\\\\\x > out.txt`');
  });

  it('turns a typed boolean or number into a typed param', async () => {
    const b = new SessionBuilder()
      .prompt('retry the job 3 times')
      .bash('./run.sh --retries 3', 'ok')
      .stop();
    const c = await compileEpisode(segment(b.lines, { root: ROOT })[0]!);
    if (!c.ok) throw new Error(c.reason);
    expect(c.params).toEqual({ retries: 3 });
    expect(c.source).toContain('retries: z.number()');
  });
});

describe('PowerShell recordings (Windows)', () => {
  const psEpisode = (prompt: string, commands: [string, string][]) => {
    const b = new SessionBuilder().prompt(prompt);
    for (const [command, stdout] of commands)
      b.tool(
        'PowerShell',
        { command, description: `Run ${command.split(' ')[0]}` },
        { stdout, stderr: '' },
      );
    return segment(b.stop('Done.').lines, { root: ROOT })[0]!;
  };

  it('compiles the real-session example into a ps step with a param', async () => {
    const ep = psEpisode('bump the version with npm version minor --no-git-tag-version', [
      ['npm version minor --no-git-tag-version', 'v1.1.0'],
    ]);
    expect(ep.actions[0]).toMatchObject({
      kind: 'shell',
      effect: 'local-write',
      args: { shell: 'powershell' },
    });
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    expect(c.source).toContain('ps`npm version ${params.bump} --no-git-tag-version`');
    expect(c.source).toContain('async run({ params, ps, step })');
    expect(c.params).toEqual({ bump: 'minor' });
    expect(c.cassette.sh[0]).toMatchObject({ shell: 'powershell' });
  });

  it('splices params into quoted PowerShell arguments', async () => {
    const ep = psEpisode('tag v2.3.0 and push it', [
      ["git tag 'v2.3.0'", ''],
      ['git push origin "v2.3.0"', ''],
    ]);
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    expect(c.source).toContain('ps`git tag ${params.tag}`');
    expect(c.source).toContain(
      "step.external('Run git (2)', () => ps`git push origin ${params.tag}`)",
    );
  });

  it('keeps a value spliced into a quoted message one argument on real PowerShell', async () => {
    // Regression (live eval on Windows): `-m "chore(release): "'1.3.0'"..."` is three arguments to
    // PowerShell, so the commit failed with a pathspec error. The token must start unquoted.
    const ep = psEpisode('release version 1.2.1 and commit it', [
      ['git commit -q -m "chore(release): 1.2.1"', ''],
    ]);
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    const line = c.source.split('\n').find((l) => l.includes('git commit'))!;
    expect(line).toContain('-m c"hore(release): "${params.version}');
    const filled = line
      .slice(line.indexOf('ps`') + 3, line.lastIndexOf('`'))
      .replace('${params.version}', quotePs('2.0.0'));
    expect(parsePowerShell(filled)!.items[0]!.commands[0]!.words.map((w) => w.value)).toEqual([
      'git',
      'commit',
      '-q',
      '-m',
      'chore(release): 2.0.0',
    ]);
  });

  it('splices values into the quoted text of a small PowerShell script', async () => {
    // Regression (third live eval): both runs rewrote the files with `foreach` and [IO.File], so
    // the script kept the recorded versions and could only redo the recorded run.
    const ep = psEpisode('update the acme-cli version in README.md and docs/install.md to 1.6.0', [
      [
        "foreach ($f in 'README.md','docs/install.md') { $c = [IO.File]::ReadAllText(\"$PWD/$f\"); [IO.File]::WriteAllText(\"$PWD/$f\", $c.Replace('acme-cli@1.5.0','acme-cli@1.6.0')) }",
        '',
      ],
    ]);
    expect(ep.actions[0]).toMatchObject({ effect: 'local-write' });
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    expect(c.source).toContain("ps.raw(`foreach ($f in 'README.md',");
    expect(c.source).toContain(
      "@${String(params.version).replace(/['\\u2018-\\u201b]/g, '$&$&')}')) }`)",
    );
    expect(c.source).not.toContain("1.6.0'))");
  });

  it('keeps complex PowerShell verbatim and treats it as unknown', async () => {
    const ep = psEpisode('clean up', [
      ['Get-ChildItem *.log | ForEach-Object { Remove-Item $_ }', ''],
    ]);
    const c = await compileEpisode(ep);
    if (!c.ok) throw new Error(c.reason);
    expect(c.plan.effects).toContain('unknown');
    expect(c.source).toContain('ps`Get-ChildItem *.log | ForEach-Object { Remove-Item $_ }`');
  });

  it('reads PowerShell results in other shapes', () => {
    const b = new SessionBuilder()
      .prompt('x')
      .tool('PowerShell', { command: 'git status' }, 'On branch main');
    b.tool('PowerShell', { command: 'git log -1' }, { output: 'abc fix' });
    b.tool('PowerShell', { command: 'git rev-parse HEAD' }, { text: 'deadbeef' });
    const ep = segment(b.lines, { root: ROOT })[0]!;
    expect(ep.actions.map((a) => a.result.output)).toEqual([
      'On branch main',
      'abc fix',
      '{"text":"deadbeef"}',
    ]);
  });
});

describe('flags typed in prompts', () => {
  it('are not parameters (Bash too)', async () => {
    const b = new SessionBuilder()
      .prompt('bump the version with npm version minor --no-git-tag-version')
      .bash('npm version minor --no-git-tag-version', 'v1.1.0')
      .stop();
    const c = await compileEpisode(segment(b.lines, { root: ROOT })[0]!);
    if (!c.ok) throw new Error(c.reason);
    expect(c.params).toEqual({ bump: 'minor' });
    expect(c.plan.name).toBe('bump-version-npm');
  });
});

describe('step names', () => {
  it('show parameters as placeholders instead of the recorded values', async () => {
    const b = new SessionBuilder().prompt('bump the version with npm version minor');
    b.tool(
      'PowerShell',
      {
        command: 'npm version minor --no-git-tag-version',
        description: 'Bump minor version without git tag',
      },
      { stdout: 'v1.1.0' },
    );
    const c = await compileEpisode(segment(b.stop().lines, { root: ROOT })[0]!);
    if (!c.ok) throw new Error(c.reason);
    expect(c.source).toContain(
      // The run shows the value it used: "Bump patch version without git tag".
      'step(`Bump ${params.bump} version without git tag`, () => ps`npm version ${params.bump} --no-git-tag-version`)',
    );
  });
});
