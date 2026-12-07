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
