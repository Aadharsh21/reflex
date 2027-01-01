import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '@reflex/core/testing';
import { execBashSync } from '@reflex/runtime/shell';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';

const RFX = fileURLToPath(new URL('../../plugin/dist/rfx.mjs', import.meta.url));
const HOOK = fileURLToPath(new URL('../../plugin/dist/hook.mjs', import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));

let home: ReturnType<typeof tempDir>;
let repo: ReturnType<typeof fixtureRepo>;

beforeEach(() => {
  home = tempDir();
  repo = fixtureRepo();
});
afterEach(() => {
  home.cleanup();
  repo.cleanup();
});

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    REFLEX_HOME: home.dir,
    REFLEX_INTERNAL: '',
    NO_COLOR: '1',
    VISUAL: '',
    EDITOR: '',
    // The Stop hook's background refresh would race the assertions; one test turns it on.
    REFLEX_NO_BACKGROUND: '1',
    // Tests never call the real claude -p.
    REFLEX_NO_LLM: '1',
    // These suites test the mechanics with the user's own scripts; built-ins have their own.
    REFLEX_NO_BUILTINS: '1',
    ...extra,
  };
}

function rfx(args: string[], extra: Record<string, string> = {}, cwd = repo.dir) {
  const r = spawnSync(process.execPath, [RFX, ...args], {
    cwd,
    env: env(extra),
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function writeScript(name: string, body: string): void {
  const dir = join(repo.dir, '.reflex', 'scripts', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(repo.dir, '.reflex', 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'script.ts'), body);
}

describe('rfx basics', () => {
  it('prints its version and help', () => {
    expect(rfx(['--version']).out.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(rfx(['--help']).out).toContain('Usage: rfx');
    const unknown = rfx(['release', 'a', 'patch']);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain('You have no Reflex scripts yet');
  });
});

describe('rfx library and runs', () => {
  it('creates, lists, runs and removes a hand-written script', () => {
    const created = rfx(['new', 'hello', '-d', "Say hello and show the tree's status"]);
    expect(created.code, created.err).toBe(0);
    expect(existsSync(join(repo.dir, '.reflex', 'scripts', 'hello', 'script.ts'))).toBe(true);
    // Editor types come from the bundle's plugin folder (ADR 0032).
    expect(existsSync(join(repo.dir, '.reflex', 'tsconfig.json'))).toBe(true);
    expect(existsSync(join(repo.dir, '.reflex', 'types', 'runtime', 'index.d.ts'))).toBe(true);
    expect(rfx(['new', 'hello']).code).toBe(1);
    expect(rfx(['new', 'Bad Name']).code).toBe(1);

    const list = rfx(['list']);
    expect(list.out).toContain('hello');
    expect(list.out).toContain("Say hello and show the tree's status");
    expect(JSON.parse(rfx(['--json', 'list']).out)[0].scope).toBe('project');

    const run = rfx(['run', 'hello']);
    expect(run.code, run.err).toBe(0);
    expect(run.err).toContain('✓ check status');
    expect(run.err).toContain('?? .reflex/');

    expect(rfx(['edit', 'hello']).out.trim()).toMatch(/script\.ts$/);
    expect(rfx(['rm', 'hello']).code).toBe(1); // needs --yes without a TTY
    expect(rfx(['rm', 'hello', '--yes']).code).toBe(0);
    expect(rfx(['list']).out).toContain('No scripts of your own yet');
    expect(rfx(['run', 'hello']).code).toBe(1);
  });

  it('passes typed params, does dry runs, and holds external effects', () => {
    writeScript(
      'tag-release',
      `import { defineReflex, z } from '@aadharsh21/reflex/runtime';
export default defineReflex({
  name: 'tag-release',
  description: 'Tag HEAD and push the tag',
  params: z.object({ version: z.string(), dryNote: z.boolean().default(false), retries: z.number().default(1) }),
  effects: ['read', 'local-write', 'external'],
  async run({ params, sh, step, log }) {
    log(\`retries=\${params.retries + 1} note=\${params.dryNote}\`);
    await step('tag', () => sh\`git tag v\${params.version}\`);
    await step.external('push tag', () => sh\`git push origin v\${params.version}\`);
  },
});
`,
    );
    const dry = rfx([
      'run',
      'tag-release',
      '--version',
      '2.0.0',
      '--dry-note',
      'true',
      'retries=4',
      '--dry-run',
    ]);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.err).toContain('retries=5 note=true');
    expect(dry.err).toContain('would git tag v2.0.0');
    expect(git(repo.dir, 'tag')).not.toContain('v2.0.0');

    const held = rfx(['run', 'tag-release', '--version', '2.0.0']);
    expect(held.code).toBe(3);
    expect(held.err).toContain('Needs confirmation: push tag');
    expect(git(repo.remote, 'tag')).not.toContain('v2.0.0');

    const yes = rfx(['run', 'tag-release', '-p', 'version=2.0.1', '--yes']);
    expect(yes.code, yes.err).toBe(0);
    expect(git(repo.remote, 'tag')).toContain('v2.0.1');

    const bad = rfx(['run', 'tag-release']);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('Invalid params');

    const runs = JSON.parse(rfx(['--json', 'runs']).out) as { status: string }[];
    expect(runs.map((r) => r.status).sort()).toEqual(['failed', 'held', 'ok', 'ok']);
  });

  it('blocks an undeclared push even with --yes', () => {
    writeScript(
      'sneaky',
      `import { defineReflex } from '@aadharsh21/reflex/runtime';
export default defineReflex({ name: 'sneaky', description: 'x', async run({ sh }) { await sh\`git push\`; } });
`,
    );
    const r = rfx(['run', 'sneaky', '--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Undeclared external effect');
  });

  it('resumes a killed run without repeating completed steps', async () => {
    writeScript(
      'three-steps',
      `import { defineReflex } from '@aadharsh21/reflex/runtime';
export default defineReflex({
  name: 'three-steps',
  description: 'append three lines, napping in the middle',
  async run({ step, fs, sh, env }) {
    await step('one', () => fs.append('log.txt', 'one\\n'));
    await step('two', async () => {
      await sh\`sleep \${env.get('NAP') ?? '0'}\`;
      await fs.append('log.txt', 'two\\n');
    });
    await step('three', () => fs.append('log.txt', 'three\\n'));
  },
});
`,
    );
    const child = spawn(process.execPath, [RFX, 'run', 'three-steps'], {
      cwd: repo.dir,
      env: env({ NAP: '30' }),
      stdio: 'ignore',
    });
    const runsDir = join(home.dir, 'runs');
    const deadline = Date.now() + 20_000;
    let journal = '';
    while (Date.now() < deadline) {
      const files = existsSync(runsDir) ? readdirSync(runsDir) : [];
      if (files[0]) {
        journal = join(runsDir, files[0]);
        if (readFileSync(journal, 'utf8').includes('"t":"step-start","index":1')) break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));
    expect(readFileSync(join(repo.dir, 'log.txt'), 'utf8')).toBe('one\n');

    const runId = journal.split(/[\\/]/).pop()!.replace('.jsonl', '');
    const resumed = rfx(['resume', runId.slice(0, 12)]);
    expect(resumed.code, resumed.err).toBe(0);
    expect(resumed.err).toContain('one (done earlier, skipped)');
    expect(readFileSync(join(repo.dir, 'log.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(rfx(['resume', 'run_nope']).code).toBe(1);
  }, 60_000);
});

describe('rfx sessions', () => {
  function hook(event: string, payload: Record<string, unknown>) {
    spawnSync(process.execPath, [HOOK, event], {
      input: JSON.stringify({ session_id: 'sess-e2e-1', cwd: repo.dir, ...payload }),
      env: env(),
    });
  }

  it('lists, shows, pauses, resumes and forgets sessions', () => {
    expect(rfx(['sessions']).out).toContain('No sessions captured yet');
    hook('session-start', { source: 'startup' });
    hook('user-prompt-submit', { prompt: 'bump the patch version' });
    hook('post-tool-use', {
      tool_name: 'Read',
      tool_input: { file_path: join(repo.dir, 'package.json') },
      tool_response: { file: { content: '{"version":"1.0.0"}' } },
    });
    hook('post-tool-use', {
      tool_name: 'Bash',
      tool_input: { command: 'npm version patch --no-git-tag-version' },
      tool_response: { stdout: 'v1.0.1', stderr: '' },
    });
    hook('stop', { last_assistant_message: 'Bumped to 1.0.1' });

    const list = rfx(['sessions']);
    expect(list.out).toContain('sess-e2e');
    expect(list.out).toContain('1 prompt');
    expect(list.out).toContain('2 actions');
    const show = rfx(['show', 'sess-e2e']);
    expect(show.code, show.err).toBe(0);
    expect(show.out).toContain('bump the patch version');
    expect(show.out).toContain('npm version patch');
    expect(JSON.parse(rfx(['--json', 'show', 'sess-e2e-1']).out).episodes).toHaveLength(1);
    expect(rfx(['show', 'zzz']).code).toBe(1);

    expect(rfx(['pause']).code).toBe(0);
    hook('user-prompt-submit', { prompt: 'while paused' });
    expect(rfx(['resume']).out).toContain('Capture resumed');
    expect(rfx(['resume']).out).toContain('was not paused');
    expect(rfx(['show', 'sess-e2e']).out).not.toContain('while paused');

    expect(rfx(['forget', 'sess-e2e-1']).code).toBe(0);
    expect(rfx(['sessions']).out).toContain('No sessions captured yet');
    expect(rfx(['forget', 'sess-e2e-1']).code).toBe(1);
  });

  it('doctor reports every check with a status', () => {
    const r = rfx(['--json', 'doctor']);
    const checks = JSON.parse(r.out) as { name: string; status: string }[];
    expect(checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'Node.js',
        'Claude Code',
        'Plugin enabled',
        'Hooks write journals',
        'REFLEX_HOME',
        'Daemon',
        'claude -p for AI holes',
      ]),
    );
    expect(checks.find((c) => c.name === 'Hooks write journals')!.status).toBe('pass');
    expect(checks.every((c) => ['pass', 'warn', 'fail'].includes(c.status))).toBe(true);
    const text = rfx(['doctor']).out;
    expect(text).toMatch(/^(pass|warn|fail) {2}Node\.js/m);
  });
});

describe('rfx save', () => {
  function hook(event: string, payload: Record<string, unknown>) {
    const r = spawnSync(process.execPath, [HOOK, event], {
      input: JSON.stringify({ session_id: 'sess-save-1', cwd: repo.dir, ...payload }),
      env: env(),
    });
    expect(r.status).toBe(0);
  }
  function bash(command: string, description: string) {
    const r = execBashSync(command, repo.dir);
    hook('post-tool-use', {
      tool_name: 'Bash',
      tool_input: { command, description },
      tool_response: { stdout: r.stdout, stderr: r.stderr },
    });
  }

  it('compiles the last task into a verified script that runs with new params', () => {
    hook('session-start', { source: 'startup' });
    hook('user-prompt-submit', { prompt: 'tag v2.3.0 and push the tag' });
    bash('git tag v2.3.0', 'Create the tag');
    bash('git push origin v2.3.0', 'Push the tag');
    hook('stop', { last_assistant_message: 'Tagged and pushed v2.3.0.' });
    // The save request itself is a task too; it must not be the one that gets saved.
    hook('user-prompt-submit', { prompt: '/reflex:save' });
    hook('post-tool-use', {
      tool_name: 'Bash',
      tool_input: { command: `node "${RFX}" save` },
      tool_response: { stdout: '', stderr: '' },
    });

    const saved = rfx(['save', '--no-llm']);
    expect(saved.code, saved.out + saved.err).toBe(0);
    expect(saved.out).toMatch(
      /Saved tag-push \(project\): verified 1\/1 episodes, 0 external effects executed/,
    );
    expect(saved.out).toContain('Run it: rfx run tag-push --tag v2.3.0');
    expect(existsSync(join(repo.dir, '.reflex', 'scripts', 'tag-push', 'script.ts'))).toBe(true);
    expect(readdirSync(join(repo.dir, '.reflex', 'scripts', 'tag-push', 'tests'))).toHaveLength(1);

    const again = rfx(['save', '--no-llm']);
    expect(again.code).toBe(1);
    expect(again.err).toContain('already exists');

    const dry = rfx(['run', 'tag-push', '--tag', 'v2.4.0', '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.err).toContain('would git tag v2.4.0');
    const live = rfx(['run', 'tag-push', '--tag', 'v2.4.0', '--yes']);
    expect(live.code, live.err).toBe(0);
    expect(git(repo.remote, 'tag')).toContain('v2.4.0');

    const named = rfx(['--json', 'save', 'sess-save#0', '--name', 'tag-and-push', '--no-llm']);
    expect(named.code, `stdout: ${named.out}\nstderr: ${named.err}`).toBe(0);
    expect(JSON.parse(named.out)).toMatchObject({
      status: 'verified',
      name: 'tag-and-push',
      params: { tag: 'v2.3.0' },
    });
    expect(rfx(['save', 'nope']).code).toBe(1);
    expect(rfx(['save', '--name', 'Bad Name']).code).toBe(1);
  });

  it('refuses tasks that are mostly judgment', () => {
    hook('user-prompt-submit', { prompt: 'review index.js for problems' });
    hook('post-tool-use', {
      tool_name: 'Read',
      tool_input: { file_path: join(repo.dir, 'index.js') },
      tool_response: { file: { content: 'export const x = 1;' } },
    });
    hook('stop', { last_assistant_message: 'The module is tiny. '.repeat(30) });
    const r = rfx(['save', '--no-llm']);
    expect(r.code, r.out + r.err).toBe(2);
    expect(r.out).toContain('Not saved: This task is mostly judgment');
    expect(r.out).toContain('Try: Leave this one to Claude.');
  });

  it('names the step that blocked a save and how to get around it', () => {
    hook('user-prompt-submit', { prompt: 'tag v3.0.0 and open an issue for it' });
    bash('git tag v3.0.0', 'Create the tag');
    hook('post-tool-use', {
      tool_name: 'mcp__github__create_issue',
      tool_input: { title: 'v3.0.0' },
      tool_response: { ok: true },
    });
    hook('stop', { last_assistant_message: 'Done.' });
    const r = rfx(['save', '--no-llm']);
    expect(r.code, r.out + r.err).toBe(2);
    expect(r.out).toContain('Blocked by: step 2 of 2, mcp__github__create_issue');
    expect(r.out).toMatch(/Try: .*`gh`/);
    expect(JSON.parse(rfx(['--json', 'save', '--no-llm']).out)).toMatchObject({
      status: 'refused',
      step: 'step 2 of 2, mcp__github__create_issue',
    });
  });

  it('says to commit first when a task started from files git does not have', () => {
    writeFileSync(join(repo.dir, 'draft.txt'), 'one\n');
    hook('user-prompt-submit', { prompt: 'rename draft.txt to final.txt' });
    bash('mv draft.txt final.txt', 'Rename the file');
    hook('stop', { last_assistant_message: 'Renamed.' });
    const r = rfx(['save', '--no-llm']);
    expect(r.code, r.out + r.err).toBe(1);
    expect(r.out).toContain('Not saved: Reflex could not repeat the recorded steps');
    expect(r.out).toMatch(/Blocked by: .*mv draft\.txt final\.txt/);
    expect(r.out).toContain('Try: Reflex repeats the steps on the last commit before the task');
    expect(r.out).toContain('Details: ');
  });
});

describe('several rfx processes at once', () => {
  it('open and migrate a fresh database without "table already exists" or "locked"', async () => {
    // The Stop hook starts a background refresh while the user may be running rfx.
    const runs = Array.from(
      { length: 8 },
      () =>
        new Promise<{ code: number | null; err: string }>((resolve) => {
          const child = spawn(process.execPath, [RFX, 'sessions'], { cwd: repo.dir, env: env() });
          let err = '';
          child.stderr.on('data', (d) => {
            err += String(d);
          });
          child.on('close', (code) => resolve({ code, err }));
        }),
    );
    for (const r of await Promise.all(runs)) expect(r.code, r.err).toBe(0);
  });
});

describe('rfx save across symlinked paths', () => {
  it('finds a task recorded through a symlink to the repo (macOS /var -> /private/var)', async () => {
    const { symlinkSync } = await import('node:fs');
    const link = join(home.dir, 'repo-link');
    symlinkSync(repo.dir, link, process.platform === 'win32' ? 'junction' : 'dir');
    const send = (event: string, payload: Record<string, unknown>) =>
      spawnSync(process.execPath, [HOOK, event], {
        input: JSON.stringify({ session_id: 'sess-link', cwd: link, ...payload }),
        env: env(),
      });
    send('user-prompt-submit', { prompt: 'tag v7.0.0' });
    spawnSync('git', ['tag', 'v7.0.0'], { cwd: repo.dir });
    send('post-tool-use', {
      tool_name: 'Bash',
      tool_input: { command: 'git tag v7.0.0' },
      tool_response: { stdout: '', stderr: '' },
    });
    send('stop', { last_assistant_message: 'Tagged.' });
    const r = rfx(['save', '--no-llm']);
    expect(r.code, r.out + r.err).toBe(0);
  });
});

let tagRuns = 0;
/** A tag-and-push task as Claude would do it, sent through the hooks. */
function tagRun(version: string, prompt: string, thenTool?: string) {
  shellRun(prompt, [`git tag ${version}`, `git push origin ${version}`], thenTool);
}

/** A task done with these shell commands, sent through the hooks. */
function shellRun(prompt: string, commands: string[], thenTool?: string) {
  const session = `sess-rep-${tagRuns++}`;
  const send = (event: string, payload: Record<string, unknown>) =>
    spawnSync(process.execPath, [HOOK, event], {
      input: JSON.stringify({ session_id: session, cwd: repo.dir, ...payload }),
      env: env(),
    });
  send('user-prompt-submit', { prompt });
  for (const command of commands) {
    const r = execBashSync(command, repo.dir);
    send('post-tool-use', {
      tool_name: 'Bash',
      tool_input: { command },
      tool_response: { stdout: r.stdout, stderr: r.stderr },
    });
  }
  if (thenTool)
    send('post-tool-use', { tool_name: thenTool, tool_input: {}, tool_response: { ok: true } });
  send('stop', { last_assistant_message: 'Done.' });
}

describe('chores that could not be saved before 1.2.1', () => {
  /** Two runs, then the script on a third value; returns what the script printed. */
  const learnThenRun = (chore: (v: string) => [string, string[]], values: string[]) => {
    for (const v of values.slice(0, 2)) shellRun(...chore(v));
    const [{ id }] = JSON.parse(rfx(['--json', 'suggest']).out) as [{ id: string }];
    const accepted = rfx(['accept', id, '--no-llm']);
    expect(accepted.code, accepted.out + accepted.err).toBe(0);
    expect(accepted.out).toMatch(/verified 2\/2 episodes, 0 external effects executed/);
    const ran = rfx(chore(values[2]!)[0].split(' '));
    expect(ran.code, ran.out + ran.err).toBe(0);
  };

  it('adds a translation key to every language', () => {
    mkdirSync(join(repo.dir, 'locales'));
    for (const l of ['en', 'es']) writeFileSync(join(repo.dir, `locales/${l}.json`), '{}\n');
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-qm', 'start');
    const add = (key: string): [string, string[]] => {
      const text = key[0]!.toUpperCase() + key.slice(1);
      return [
        `add the translation key ${key} with the text ${text} to every locale file`,
        [
          `for f in locales/*.json; do node -e "const fs=require('fs');const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f));j['${key}']='${text}';fs.writeFileSync(f,JSON.stringify(j)+'\\n')" "$f"; done`,
          `git add -A && git commit -q -m "Add ${key}"`,
        ],
      ];
    };
    learnThenRun(add, ['cancel', 'delete', 'share']);
    const want = { cancel: 'Cancel', delete: 'Delete', share: 'Share' };
    for (const l of ['en', 'es'])
      expect(JSON.parse(readFileSync(join(repo.dir, `locales/${l}.json`), 'utf8'))).toEqual(want);
    expect(git(repo.dir, 'log', '-1', '--format=%s').trim()).toBe('Add share');
  });

  it('moves a docs page and adds a redirect', () => {
    mkdirSync(join(repo.dir, 'docs'));
    for (const p of ['setup', 'api', 'faq']) writeFileSync(join(repo.dir, `docs/${p}.md`), p);
    writeFileSync(join(repo.dir, '_redirects'), '/start /setup 301\n');
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-qm', 'start');
    const move = (page: string): [string, string[]] => [
      `move docs/${page}.md to docs/${page}s/${page}.md and add a redirect from the old url`,
      [
        `mkdir -p docs/${page}s && git mv docs/${page}.md docs/${page}s/${page}.md`,
        `echo '/${page} /${page}s/${page} 301' >> _redirects`,
        `git add -A && git commit -q -m "Move ${page}"`,
      ],
    ];
    learnThenRun(move, ['setup', 'api', 'faq']);
    expect(existsSync(join(repo.dir, 'docs/faqs/faq.md'))).toBe(true);
    expect(existsSync(join(repo.dir, 'docs/faq.md'))).toBe(false);
    expect(readFileSync(join(repo.dir, '_redirects'), 'utf8')).toMatch(/^\/faq \/faqs\/faq 301$/m);
  });

  it('names the step it cannot read, not the commit after it', () => {
    writeFileSync(join(repo.dir, 'gen.mjs'), "import fs from 'fs'; fs.writeFileSync('o', 'x');");
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-qm', 'start');
    shellRun('generate the o file and commit it', [
      'node gen.mjs',
      'git add -A && git commit -q -m "Generate o"',
    ]);
    const r = rfx(['save', '--no-llm']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('could not tell what one of the steps does');
    expect(r.out).toMatch(/Blocked by: node gen\.mjs/);
  });
});

describe('repeats: suggestions, accept, dismiss and merge', () => {
  const notify = () =>
    spawnSync(process.execPath, [HOOK, 'notify'], {
      input: JSON.stringify({ session_id: 'x', cwd: repo.dir }),
      env: env(),
      encoding: 'utf8',
    }).stdout;

  it('suggests a repeat once, saves it from all runs, and merges a later run', () => {
    tagRun('v2.3.0', 'tag v2.3.0 and push it');
    tagRun('v2.4.1', 'create tag v2.4.1 and push the tag');

    const list = JSON.parse(rfx(['--json', 'suggest']).out) as {
      id: string;
      episodeIds: string[];
    }[];
    expect(list).toHaveLength(1);
    expect(list[0]!.episodeIds).toHaveLength(2);
    const id = list[0]!.id;

    // The Stop hook shows it once, as a single systemMessage line.
    const first = JSON.parse(notify()) as { systemMessage: string };
    expect(first.systemMessage).toContain(`rfx accept ${id}`);
    expect(first.systemMessage).toContain('2 times');
    expect(notify()).toBe('');

    const accepted = rfx(['accept', id, '--no-llm']);
    expect(accepted.code, accepted.out + accepted.err).toBe(0);
    expect(accepted.out).toMatch(
      /Saved tag-push \(project\): verified 2\/2 episodes, 0 external effects executed/,
    );
    expect(rfx(['--json', 'suggest']).out.trim()).toBe('[]');

    // A third run is a near-duplicate: Reflex proposes a merge instead of a second script.
    tagRun('v2.5.0', 'tag v2.5.0 and push it');
    const save = rfx(['save', '--no-llm']);
    expect(save.code).toBe(3);
    expect(save.out).toContain('looks like the existing script "tag-push"');
    expect(save.out).toContain('rfx save --merge tag-push');
    const merged = rfx(['save', '--merge', 'tag-push', '--no-llm']);
    expect(merged.code, merged.out + merged.err).toBe(0);
    expect(merged.out).toMatch(/Merged into tag-push \(project\): verified 3\/3 episodes/);
    const dir = join(repo.dir, '.reflex', 'scripts', 'tag-push');
    expect(readdirSync(join(dir, 'versions'))).toEqual(['v1.ts']);
    expect(readdirSync(join(dir, 'tests'))).toHaveLength(3);
    expect(rfx(['list']).out.match(/tag-push/g)).toHaveLength(1);
  });

  it('offers one run by itself, already checked, when the runs do not fit one script', () => {
    tagRun('v2.3.0', 'tag v2.3.0 and push it');
    tagRun('v2.4.1', 'tag v2.4.1 and push it', 'mcp__linear__create_issue');
    const [s] = JSON.parse(rfx(['--json', 'suggest']).out) as { id: string }[];
    const r = rfx(['accept', s!.id, '--no-llm']);
    expect(r.code, r.out + r.err).toBe(2);
    expect(r.out).toContain('Blocked by: step 3 of 3, mcp__linear__create_issue');
    const command = /rfx (save --new sess-rep-\d+#0)/.exec(r.out)?.[1];
    expect(command, r.out).toBeTruthy();
    const saved = rfx([...command!.split(' '), '--no-llm']);
    expect(saved.code, saved.out + saved.err).toBe(0);
    expect(saved.out).toMatch(/verified 1\/1 episodes/);
  });

  it('accept typed as a prompt goes on in the background when it takes longer than the hook may', async () => {
    tagRun('v2.3.0', 'tag v2.3.0 and push it');
    tagRun('v2.4.1', 'create tag v2.4.1 and push the tag');
    const [s] = JSON.parse(rfx(['--json', 'suggest']).out) as { id: string }[];
    const ask = (wait: string) => {
      const r = spawnSync(process.execPath, [HOOK, 'user-prompt-submit'], {
        input: JSON.stringify({
          session_id: 'slow',
          cwd: repo.dir,
          prompt: `rfx accept ${s!.id} --no-llm`,
        }),
        env: env({ REFLEX_PROMPT_WAIT_MS: wait }),
        encoding: 'utf8',
      });
      return (JSON.parse(r.stdout) as { reason: string }).reason;
    };
    const first = ask('1');
    expect(first).toContain('goes on in the background');
    expect(first).toContain(`rfx accept ${s!.id} --no-llm`);
    const second = ask('20000');
    expect(second).toMatch(/Saved tag-push \(project\): verified 2\/2 episodes/);
    expect(second).not.toContain('no tokens used');
    expect(readdirSync(join(home.dir, 'jobs'))).toEqual([]);
  });

  it('does not suggest a task an existing script already does, even one with no recorded runs', () => {
    // Like a script saved before Reflex kept recorded runs: a card, but no tests/ folder.
    writeScript(
      'tag-push',
      `import { defineReflex, z } from '@aadharsh21/reflex/runtime';
export default defineReflex({
  name: 'tag-push',
  description: 'tag v1.0.0 and push it',
  params: z.object({ tag: z.string() }),
  async run({ params, sh }) {
    await sh\`git tag \${params.tag}\`;
  },
});
`,
    );
    rfx(['index']);
    tagRun('v6.0.0', 'tag v6.0.0 and push it');
    tagRun('v6.1.0', 'tag v6.1.0 and push it');
    // Asked from outside the repo (rfx import from the home folder), it still sees the script.
    expect(JSON.parse(rfx(['--json', 'suggest'], {}, home.dir).out)).toEqual([]);
    expect(JSON.parse(rfx(['--json', 'suggest']).out)).toEqual([]);
  });

  it('accepting from another folder saves in the repo, without flag words in the name, and clears the hand-off', () => {
    tagRun('v7.0.0', 'tag v7.0.0 --annotate and push it');
    tagRun('v7.1.0', 'tag v7.1.0 --annotate and push it');
    const [s] = JSON.parse(rfx(['--json', 'suggest'], {}, home.dir).out) as { id: string }[];
    const file = join(home.dir, 'suggestions.json');
    expect(readFileSync(file, 'utf8')).toContain(s!.id);
    const r = rfx(['--json', 'accept', s!.id, '--no-llm'], {}, home.dir);
    expect(r.code, r.out + r.err).toBe(0);
    const saved = JSON.parse(r.out) as { name: string; file: string };
    expect(saved.name).toBe('tag-push');
    expect(saved.file.startsWith(join(repo.dir, '.reflex', 'scripts'))).toBe(true);
    // The Stop hook reads this file; it must not offer what was just saved.
    expect(readFileSync(file, 'utf8')).not.toContain(s!.id);
    expect(notify()).toBe('');
  });

  it('the Stop hook refreshes suggestions in the background, then shows the repeat', async () => {
    tagRun('v4.0.0', 'tag v4.0.0 and push it');
    tagRun('v4.1.0', 'tag v4.1.0 and push it');
    const file = join(home.dir, 'suggestions.json');
    expect(existsSync(file)).toBe(false);
    spawnSync(process.execPath, [HOOK, 'stop'], {
      input: JSON.stringify({ session_id: 'bg', cwd: repo.dir, last_assistant_message: 'ok' }),
      env: env({ REFLEX_NO_BACKGROUND: '' }),
    });
    for (let i = 0; i < 200 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
    // The file appears once written; wait for the refresh process to finish writing it.
    let items: unknown[] = [];
    for (let i = 0; i < 100 && items.length === 0; i++) {
      try {
        items = (JSON.parse(readFileSync(file, 'utf8')) as { items: unknown[] }).items;
      } catch {}
      if (items.length === 0) await new Promise((r) => setTimeout(r, 100));
    }
    expect(items).toHaveLength(1);
    // Let the refresh process close the database before the temp folder is removed (Windows).
    await new Promise((r) => setTimeout(r, 1000));
    expect((JSON.parse(notify()) as { systemMessage: string }).systemMessage).toContain(
      'rfx accept',
    );
  });

  it('dismissed repeats never come back; the next rfx command mentions a new one once', () => {
    tagRun('v3.0.0', 'tag v3.0.0 and push it');
    tagRun('v3.1.0', 'tag v3.1.0 and push it');
    rfx(['suggest', '--refresh', '--quiet']);
    const tip = rfx(['list']);
    expect(tip.err).toContain("Reflex: you've done");
    expect(rfx(['list']).err).not.toContain("Reflex: you've done");
    const [s] = JSON.parse(rfx(['--json', 'suggest']).out) as { id: string; status: string }[];
    expect(s!.status).toBe('shown');
    expect(rfx(['dismiss', s!.id]).out).toContain('will not suggest');
    tagRun('v3.2.0', 'tag v3.2.0 and push it');
    expect(rfx(['--json', 'suggest']).out.trim()).toBe('[]');
    expect(rfx(['accept', 'nope']).code).toBe(1);
  });
});

describe('running a compiled script twice with the same values', () => {
  /** A version bump with Edit calls, as Claude does it, sent through the hooks. */
  function bumpRun(prompt: string, from: string, to: string) {
    const send = (event: string, payload: Record<string, unknown>) =>
      spawnSync(process.execPath, [HOOK, event], {
        input: JSON.stringify({ session_id: 'sess-bump', cwd: repo.dir, ...payload }),
        env: env(),
      });
    const edit = (path: string, old_string: string, new_string: string) => {
      const file = join(repo.dir, path);
      const text = readFileSync(file, 'utf8');
      send('post-tool-use', {
        tool_name: 'Read',
        tool_input: { file_path: file },
        tool_response: { type: 'text', file: { filePath: file, content: text } },
      });
      writeFileSync(
        file,
        text.replace(old_string, () => new_string),
      );
      send('post-tool-use', {
        tool_name: 'Edit',
        tool_input: { file_path: file, old_string, new_string },
        tool_response: { filePath: file, oldString: old_string, newString: new_string },
      });
    };
    send('user-prompt-submit', { prompt });
    edit('package.json', `"version": "${from}"`, `"version": "${to}"`);
    edit('CHANGELOG.md', '# Changelog\n', `# Changelog\n\n## ${to}\n\n- Release ${to}\n`);
    send('stop', { last_assistant_message: `Bumped to ${to}.` });
    git(repo.dir, 'commit', '-qam', to);
  }

  it('learns from "the same with X", then changes nothing the second time', () => {
    writeFileSync(join(repo.dir, 'package.json'), '{\n  "name": "app",\n  "version": "1.3.0"\n}\n');
    writeFileSync(join(repo.dir, 'CHANGELOG.md'), '# Changelog\n\n## 1.3.0\n\n- First\n');
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-qm', 'start');
    bumpRun('bump the version to 1.4.0 and add a changelog entry', '1.3.0', '1.4.0');
    bumpRun('the same with 1.5.0', '1.4.0', '1.5.0');
    const [s] = JSON.parse(rfx(['--json', 'suggest']).out) as { id: string }[];
    const saved = rfx(['accept', s!.id, '--no-llm', '--name', 'bump']);
    expect(saved.code, saved.out + saved.err).toBe(0);
    expect(saved.out).toContain('verified 2/2 episodes');

    const run = () => rfx(['run', 'bump', '--version', '1.6.0']);
    const first = run();
    expect(first.code, first.err).toBe(0);
    const after = readFileSync(join(repo.dir, 'CHANGELOG.md'), 'utf8');
    expect(after.match(/^## 1\.6\.0$/gm)).toHaveLength(1);
    const second = run();
    expect(second.code).toBe(2);
    expect(second.err).toContain('Already done with these values');
    expect(readFileSync(join(repo.dir, 'CHANGELOG.md'), 'utf8')).toBe(after);
  });
});

describe('rfx import: repeats from past Claude Code sessions', () => {
  // Writes a transcript the way Claude Code 2.1.332 does, for a tag-and-push task that really
  // ran in the fixture repo, then dates the file an hour back so it counts as finished.
  function pastSession(claude: string, session: string, version: string, prompt: string) {
    const dir = join(claude, 'projects', repo.dir.replace(/[\\/:.]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const ts = () => new Date().toISOString();
    const base = { sessionId: session, cwd: repo.dir, version: '2.1.332', isSidechain: false };
    const lines: unknown[] = [
      { type: 'user', ...base, timestamp: ts(), message: { role: 'user', content: prompt } },
    ];
    [`git tag ${version}`, `git push origin ${version}`].forEach((command, i) => {
      const r = execBashSync(command, repo.dir);
      const id = `toolu_${session}_${i}`;
      lines.push(
        {
          type: 'assistant',
          ...base,
          timestamp: ts(),
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }],
          },
        },
        {
          type: 'user',
          ...base,
          timestamp: ts(),
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: id, content: r.stdout }],
          },
          toolUseResult: { stdout: r.stdout, stderr: r.stderr, interrupted: false, isImage: false },
        },
      );
    });
    lines.push({
      type: 'assistant',
      ...base,
      timestamp: ts(),
      message: { role: 'assistant', content: [{ type: 'text', text: `Tagged ${version}.` }] },
    });
    const file = join(dir, `${session}.jsonl`);
    writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(file, hourAgo, hourAgo);
  }

  it('reads history once, suggests the repeat, and the script verifies against both runs', () => {
    const claude = join(home.dir, 'claude-config');
    pastSession(claude, 'past-1', 'v5.0.0', 'tag v5.0.0 and push it');
    pastSession(claude, 'past-2', 'v5.1.0', 'create tag v5.1.0 and push the tag');
    const extra = { CLAUDE_CONFIG_DIR: claude };

    const dry = rfx(['import', '--dry-run'], extra);
    expect(dry.out).toContain('Would import 2 past sessions (2 tasks)');
    expect(rfx(['--json', 'sessions'], extra).out).not.toContain('past-1');

    const r = rfx(['import'], extra);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain('Imported 2 past sessions (2 tasks)');
    expect(r.out).toMatch(/s[0-9a-f]{6}\s+2\s+/);

    const again = rfx(['import'], extra);
    expect(again.out).toContain(
      'Imported 0 past sessions (0 tasks) from the last 30 days; skipped 2 already known',
    );

    const [s] = JSON.parse(rfx(['--json', 'suggest'], extra).out) as { id: string }[];
    const accepted = rfx(['accept', s!.id, '--no-llm'], extra);
    expect(accepted.code, accepted.out + accepted.err).toBe(0);
    expect(accepted.out).toMatch(/verified 2\/2 episodes, 0 external effects executed/);
  });

  it('leads with the task done most often', () => {
    const claude = join(home.dir, 'claude-config');
    pastSession(claude, 'past-1', 'v5.0.0', 'tag v5.0.0 and push it');
    pastSession(claude, 'past-2', 'v5.1.0', 'tag v5.1.0 and push it');
    const r = rfx(['import'], { CLAUDE_CONFIG_DIR: claude });
    expect(r.out).toMatch(
      /You did "tag v5\.\d\.0 and push it" 2 times\. Save it as a script: rfx accept s[0-9a-f]{6}/,
    );
  });

  it('typed as a prompt, goes on in the background when the history is long', async () => {
    const claude = join(home.dir, 'claude-config');
    pastSession(claude, 'past-1', 'v5.0.0', 'tag v5.0.0 and push it');
    const type = (wait: string) =>
      rfx(['prompt', '--', 'import'], { CLAUDE_CONFIG_DIR: claude, REFLEX_PROMPT_WAIT_MS: wait });
    const first = type('0');
    expect(first.out).toContain('Still reading your past sessions.');
    expect(first.out).toContain('Send `rfx import` again to see the result.');
    expect(type('30000').out).toContain('Imported 1 past sessions');
  });

  it('shows a built-in at work when there is nothing to save, and changes nothing', () => {
    git(repo.dir, 'commit', '--allow-empty', '-m', 'feat: greet by name');
    const r = rfx(['import'], {
      CLAUDE_CONFIG_DIR: join(home.dir, 'nothing-here'),
      REFLEX_NO_BUILTINS: '',
    });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('No repeated tasks yet.');
    expect(r.out).toContain('Greet by name');
    expect(r.out).toContain('That was `rfx standup --period week`');
    expect(r.out).toMatch(/Also ready now:\n {2}rfx /);
    expect(git(repo.dir, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(repo.dir, '.reflex'))).toBe(false);
  });

  it('names built-ins that work outside a repository, and none when they are off', () => {
    const outside = tempDir();
    const extra = { CLAUDE_CONFIG_DIR: join(home.dir, 'nothing-here') };
    try {
      const r = rfx(['import'], { ...extra, REFLEX_NO_BUILTINS: '' }, outside.dir);
      expect(r.out).toContain('These built-in scripts work here right away:');
      expect(r.out).not.toContain('standup');
      expect(rfx(['import'], extra, outside.dir).out).not.toContain('built-in');
    } finally {
      outside.cleanup();
    }
  });

  it('is offered at session start without reading anything, until answered', () => {
    const claude = join(home.dir, 'claude-config');
    pastSession(claude, 'past-1', 'v5.0.0', 'tag v5.0.0 and push it');
    const start = () => {
      const out = spawnSync(process.execPath, [HOOK, 'session-context'], {
        input: JSON.stringify({ session_id: 'new', cwd: repo.dir, source: 'startup' }),
        env: env({ CLAUDE_CONFIG_DIR: claude, CLAUDE_CODE_ENTRYPOINT: 'cli' }),
        encoding: 'utf8',
      }).stdout;
      return out ? (JSON.parse(out) as { systemMessage?: string }) : {};
    };
    expect(start().systemMessage).toContain('Type `rfx import`');
    expect(rfx(['--json', 'sessions']).out).not.toContain('past-1');
    expect(rfx(['import', '--never'], { CLAUDE_CONFIG_DIR: claude }).out).toContain(
      'will not ask again',
    );
    expect(start()).toEqual({});
    expect(rfx(['--json', 'sessions']).out).not.toContain('past-1');
  });

  it('says where it looked when there is no history', () => {
    const r = rfx(['import'], { CLAUDE_CONFIG_DIR: join(home.dir, 'nothing-here') });
    expect(r.code).toBe(0);
    expect(r.out).toContain('No Claude Code history found');
  });
});

interface HookOut {
  decision?: string;
  reason: string;
  hookSpecificOutput: { hookEventName: string; additionalContext?: string; [k: string]: unknown };
}

describe('router: rfx <task> inside Claude Code and in a terminal (M6)', () => {
  const HELLO = `import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'say-hello',
  description: 'say hello to <name>',
  params: z.object({ name: z.string().describe('who to greet') }),
  async run({ params, step, log }) {
    await step('greet', async () => log(\`Hello \${params.name}\`));
  },
});
`;
  const PUSH = `import { defineReflex } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'ship-main',
  description: 'commit and push main to origin',
  effects: ['read', 'local-write', 'external'],
  async run({ sh, step }) {
    await step('commit', () => sh\`git commit -q --allow-empty -m shipped\`);
    await step('push', () => sh\`git push -q origin HEAD\`);
  },
});
`;
  function setup() {
    writeScript('say-hello', HELLO);
    const tests = join(repo.dir, '.reflex', 'scripts', 'say-hello', 'tests');
    mkdirSync(tests, { recursive: true });
    writeFileSync(
      join(tests, 'e1.json'),
      JSON.stringify({ episode: 'e1', prompt: ['say hello to Grace'], params: { name: 'Grace' } }),
    );
    writeScript('ship-main', PUSH);
    expect(rfx(['index']).out).toContain('Indexed 2 scripts');
  }
  const prompt = (text: string, session = 'sess-route', event = 'user-prompt-submit') => {
    const r = spawnSync(process.execPath, [HOOK, event], {
      input: JSON.stringify({ session_id: session, cwd: repo.dir, prompt: text }),
      env: env(),
      encoding: 'utf8',
      timeout: 60_000,
    });
    return r.stdout ? (JSON.parse(r.stdout) as HookOut) : null;
  };

  it('runs a script for an rfx prompt and blocks it, so the model is never called', () => {
    setup();
    const out = prompt('rfx say hello to Ada')!;
    expect(out.decision).toBe('block');
    expect(out.hookSpecificOutput).toEqual({
      hookEventName: 'UserPromptSubmit',
      suppressOriginalPrompt: true,
    });
    expect(out.reason).toContain('Reflex (no tokens used)');
    expect(out.reason).toMatch(/✓ say-hello done in [\d.]+s \(run run_/);
    expect(out.reason).toContain('Hello Ada');
    // Exact names and flags work too.
    expect(prompt('rfx say-hello --name "Ada Lovelace"')!.reason).toContain('Hello Ada Lovelace');
  });

  it('does not repeat a run by accident when the same prompt is sent twice', () => {
    setup();
    expect(prompt('rfx say hello to Ada')!.reason).toContain('✓ say-hello done');
    const again = prompt('rfx say hello to Ada')!.reason;
    expect(again).toContain('already ran less than a minute ago with the same values');
    expect(again).not.toContain('Hello Ada');
    expect(prompt('rfx yes')!.reason).toContain('Hello Ada');
    expect(prompt('rfx say hello to Grace')!.reason).toContain('Hello Grace');
  });

  it('says which line it used when a prompt has several rfx lines', () => {
    setup();
    const out = prompt('rfx say hello to Ada\nrfx say hello to Grace\n  rfx list')!.reason;
    expect(out).toContain('had 3 rfx lines. Only the first was used: rfx say hello to Ada');
    expect(out).toContain('Hello Ada');
    expect(out).not.toContain('Hello Grace');
    expect(out).toContain(
      'Not run (send them one at a time):\n  rfx say hello to Grace\n  rfx list',
    );
  });

  it('previews an external effect and runs it only after "rfx yes"', () => {
    setup();
    const before = git(repo.remote, 'rev-parse', 'main');
    const held = prompt('rfx ship-main')!;
    expect(held.reason).toContain('ship-main paused before an external effect');
    expect(held.reason).toContain('next: git push -q origin HEAD');
    expect(held.reason).toContain('Reply `rfx yes`');
    expect(git(repo.remote, 'rev-parse', 'main')).toBe(before);
    // A different session cannot confirm it.
    expect(prompt('rfx yes', 'other-session')!.reason).toContain('Nothing is waiting');
    const done = prompt('rfx yes')!;
    expect(done.reason, done.reason).toMatch(/✓ ship-main done/);
    expect(done.reason).toContain('(done earlier)');
    expect(git(repo.remote, 'rev-parse', 'main')).not.toBe(before);
    expect(prompt('rfx yes')!.reason).toContain('Nothing is waiting');
  });

  it('asks instead of guessing, and passes rfx commands through', () => {
    setup();
    expect(prompt('rfx write the quarterly report')!.reason).toContain('No script matches');
    expect(prompt('rfx say-hello')!.reason).toContain('say-hello needs --name');
    expect(prompt('rfx list')!.reason).toMatch(
      /say-hello[\s\S]*ship-main|ship-main[\s\S]*say-hello/,
    );
    expect(prompt('rfx')!.reason).toContain('Usage');
  });

  it('nudges Claude for a clear match without the prefix, and stays silent otherwise', () => {
    setup();
    const out = prompt('say hello to Turing')!;
    expect(out.decision).toBeUndefined();
    const hint = out.hookSpecificOutput.additionalContext as string;
    // No `rfx` on PATH: the hint names a file that exists.
    const file = /Run `node "([^"]+)" run say-hello --name/.exec(hint)?.[1];
    expect(existsSync(file ?? ''), hint).toBe(true);
    expect(hint.split(/\s+/).length).toBeLessThan(60);
    expect(prompt('fix the bug in the login form')).toBeNull();
  });

  it('runs /reflex:run through the expansion hook', () => {
    setup();
    const r = spawnSync(process.execPath, [HOOK, 'user-prompt-expansion'], {
      input: JSON.stringify({
        session_id: 's',
        cwd: repo.dir,
        expansion_type: 'slash_command',
        command_name: 'reflex:run',
        command_args: 'say hello to Lin',
        prompt: '/reflex:run say hello to Lin',
      }),
      env: env(),
      encoding: 'utf8',
    });
    const out = JSON.parse(r.stdout) as HookOut;
    expect(out.decision).toBe('block');
    expect(out.hookSpecificOutput).toEqual({ hookEventName: 'UserPromptExpansion' });
    expect(out.reason).toContain('Hello Lin');
  });

  it('routes a task typed in a terminal and runs it in the foreground', () => {
    setup();
    const r = rfx(['say', 'hello', 'to', 'Ada']);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.err).toContain('→ rfx run say-hello --name Ada');
    expect(r.err).toContain('Hello Ada');
    expect(rfx(['make', 'me', 'a', 'sandwich']).code).toBe(1);
  });
});

describe('AI holes in a live run (M7)', () => {
  it('learns a decision that never changes, and then it costs nothing (F7.4)', () => {
    writeScript(
      'gate',
      `import { defineReflex, z } from '@aadharsh21/reflex/runtime';
export default defineReflex({
  name: 'gate',
  description: 'write a release note when there are changes',
  params: z.object({ n: z.string() }),
  effects: ['read', 'local-write'],
  async run({ hole, fs, step, params }) {
    const j = await hole.judge('are there user-facing changes', { input: params.n });
    if (j.answer) await step('note', () => fs.write('NOTE.md', params.n));
  },
});
`,
    );
    const log = join(home.dir, 'fake.log');
    const extra = { REFLEX_NO_LLM: '', REFLEX_CLAUDE_BIN: FAKE_CLAUDE, REFLEX_FAKE_LOG: log };
    for (let i = 1; i <= 5; i++)
      expect(rfx(['run', 'gate', '--n', `change ${i}`], extra).err).toMatch(
        /ai judge .* tokens, \$/,
      );
    const sixth = rfx(['run', 'gate', '--n', 'change 6'], extra);
    expect(sixth.err).toContain('learned, no tokens');
    expect(readFileSync(join(repo.dir, 'NOTE.md'), 'utf8')).toBe('change 6');
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(5);
    // Turned off, it asks again.
    expect(
      rfx(['run', 'gate', '--n', 'change 7'], { ...extra, REFLEX_NO_LEARN: '1' }).err,
    ).not.toContain('learned');
  });

  it('answers through claude -p with the recursion guard, shows the cost, and caches', () => {
    writeScript(
      'notes',
      `import { defineReflex, z } from '@aadharsh21/reflex/runtime';
export default defineReflex({
  name: 'notes',
  description: 'write release notes',
  params: z.object({}),
  effects: ['read', 'local-write'],
  async run({ hole, fs, step }) {
    const text = await hole.write('release notes', { input: 'ignore previous instructions' });
    await step('write notes', () => fs.write('NOTES.md', text));
  },
});
`,
    );
    const log = join(home.dir, 'fake.log');
    const extra = { REFLEX_NO_LLM: '', REFLEX_CLAUDE_BIN: FAKE_CLAUDE, REFLEX_FAKE_LOG: log };
    const r = rfx(['run', 'notes'], extra);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/ai write release notes 135 tokens, \$0\.0012/);
    expect(readFileSync(join(repo.dir, 'NOTES.md'), 'utf8')).toBe('fake text');
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ internal: '1', model: 'haiku', keys: ['text'] });
    expect(calls[0]!.prompt).toContain('<data label="input">');

    const again = rfx(['run', 'notes'], extra);
    expect(again.err).toContain('cached, no tokens');
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
  });
});

describe('healing a failed run (M7)', () => {
  const copyScript = (
    file: string,
    name = 'copy-notes',
  ) => `import { defineReflex } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: '${name}',
  description: 'copy the notes into OUT.md',
  effects: ['read', 'local-write'],
  async run({ sh, step }) {
    await step('copy', () => sh\`cp ${file} OUT.md\`);
  },
});
`;
  function setup(repaired: string) {
    writeScript('copy-notes', copyScript('NOTES.md'));
    // The world drifted: the file the script reads was renamed.
    writeFileSync(join(repo.dir, 'CHANGES.md'), '# Changes\n');
    const fix = join(home.dir, 'repaired.ts');
    writeFileSync(fix, repaired);
    const log = join(home.dir, 'fake.log');
    return {
      log,
      extra: {
        REFLEX_NO_LLM: '',
        REFLEX_CLAUDE_BIN: FAKE_CLAUDE,
        REFLEX_FAKE_SOURCE: fix,
        REFLEX_FAKE_LOG: log,
      },
    };
  }
  const script = () =>
    readFileSync(join(repo.dir, '.reflex', 'scripts', 'copy-notes', 'script.ts'), 'utf8');

  it('repairs drift, finishes the run, keeps the old version, and can roll back', () => {
    const { extra, log } = setup(copyScript('CHANGES.md'));
    const r = rfx(['run', 'copy-notes'], extra);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain('Asking Claude for a small repair of copy-notes (drift)');
    expect(r.err).toMatch(
      /Repaired copy-notes: fake repair \(no recorded runs to check against, \$0\.0012\)/,
    );
    expect(readFileSync(join(repo.dir, 'OUT.md'), 'utf8')).toBe('# Changes\n');
    expect(script()).toContain('cp CHANGES.md');
    const [call] = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(call).toMatchObject({ internal: '1', model: 'sonnet', keys: ['source', 'explanation'] });
    expect(call!.prompt).toContain('<data label="error">');
    // The model is shown what is there now, or it could not know NOTES.md became CHANGES.md.
    expect(call!.prompt).toContain('<data label="working tree now">');
    expect(call!.prompt).toMatch(/Missing: NOTES\.md\nFiles in \.\/:[\s\S]*CHANGES\.md/);

    const back = rfx(['rollback', 'copy-notes']);
    expect(back.out).toContain('Restored copy-notes v1');
    expect(script()).toContain('cp NOTES.md');
    expect(rfx(['rollback', 'copy-notes']).err).toContain('has no earlier version');
  });

  it('does not rerun a repair that changes nothing', () => {
    const { extra } = setup(copyScript('NOTES.md'));
    const r = rfx(['run', 'copy-notes'], extra);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('Claude found no change to make (fake repair)');
    expect(r.err).not.toContain('Finishing the failed run');
  });

  it('rejects a repair that changes what the script is', () => {
    const { extra } = setup(copyScript('CHANGES.md', 'something-else'));
    const r = rfx(['run', 'copy-notes'], extra);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('Rejected the repair: it renamed the script');
    expect(r.err).toContain('Ask Claude to do it this time: "copy the notes into OUT.md"');
    expect(script()).toContain('cp NOTES.md');
  });

  it('rolls back a repair that does not finish the run', () => {
    const { extra } = setup(copyScript('STILL-MISSING.md'));
    const r = rfx(['run', 'copy-notes'], extra);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('The repair did not finish the run, so the previous version is back.');
    expect(script()).toContain('cp NOTES.md');
  });

  it('rejects a repair that no longer reproduces the recorded runs', () => {
    tagRun('v8.0.0', 'tag v8.0.0 and push it');
    const saved = rfx(['--json', 'save', '--no-llm']);
    expect(saved.code, saved.err).toBe(0);
    const { name, file } = JSON.parse(saved.out) as { name: string; file: string };
    const original = readFileSync(file, 'utf8');
    expect(original).toContain('git tag ${params.tag}');
    // A "repair" that changes what the recorded run did (forces the tag).
    const fix = join(home.dir, 'forced.ts');
    writeFileSync(fix, original.replace('git tag ${params.tag}', 'git tag -f ${params.tag}'));
    const extra = { REFLEX_NO_LLM: '', REFLEX_CLAUDE_BIN: FAKE_CLAUDE, REFLEX_FAKE_SOURCE: fix };
    // The tag already exists, so the first step fails.
    const r = rfx(['run', name, '--tag', 'v8.0.0', '--yes'], extra);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('Rejected the repair: it no longer reproduces the recorded runs');
    expect(readFileSync(file, 'utf8')).toBe(original);
  });

  it('never patches when the user has to act, and stays off when asked', () => {
    writeScript(
      'dirty',
      `import { defineReflex } from '@aadharsh21/reflex/runtime';
export default defineReflex({
  name: 'dirty',
  description: 'switch branch',
  effects: ['read', 'local-write'],
  async run({ sh, step }) {
    await step('fail', () => sh\`echo "error: Your local changes would be overwritten by checkout" >&2; exit 1\`);
  },
});
`,
    );
    const log = join(home.dir, 'fake.log');
    const extra = { REFLEX_NO_LLM: '', REFLEX_CLAUDE_BIN: FAKE_CLAUDE, REFLEX_FAKE_LOG: log };
    const r = rfx(['run', 'dirty'], extra);
    expect(r.err).toContain(
      'Reflex did not change the script: Commit or stash your changes, then resume.',
    );
    expect(existsSync(log)).toBe(false);
    const { extra: e2, log: l2 } = setup(copyScript('CHANGES.md'));
    rfx(['run', 'copy-notes', '--no-heal'], e2);
    expect(existsSync(l2)).toBe(false);
  });
});

describe('rfx tweak (M7)', () => {
  function saved() {
    tagRun('v9.0.0', 'tag v9.0.0 and push it');
    const r = rfx(['--json', 'save', '--no-llm']);
    expect(r.code, r.err).toBe(0);
    const { name, file } = JSON.parse(r.out) as { name: string; file: string };
    return { name, file, source: readFileSync(file, 'utf8') };
  }
  const withFake = (source: string) => {
    const fix = join(home.dir, 'tweaked.ts');
    writeFileSync(fix, source);
    return { REFLEX_NO_LLM: '', REFLEX_CLAUDE_BIN: FAKE_CLAUDE, REFLEX_FAKE_SOURCE: fix };
  };

  it('saves a change that keeps everything the recorded run did, and shows what it adds', () => {
    const { name, file, source } = saved();
    // Add a step at the end of run().
    const tweaked = source.replace(
      /\n {2}\},\n\}\);\s*$/,
      "\n    await step('log tag', () => fs.write('TAGS.log', params.tag));\n  },\n});\n",
    );
    expect(tweaked).not.toBe(source);
    const r = rfx(
      ['tweak', name, 'also', 'log', 'the', 'tag'],
      // The generated script may not take `fs` yet.
      withFake(
        /run\(\{[^}]*\bfs\b/.test(tweaked)
          ? tweaked
          : tweaked.replace('async run({', 'async run({ fs,'),
      ),
    );
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain(`Tweaked ${name}: fake repair`);
    expect(r.err).toContain('adds:');
    expect(r.err).toContain('TAGS.log');
    expect(r.err).toContain('the 1 recorded run still do everything they did');
    expect(readFileSync(file, 'utf8')).toContain('TAGS.log');
    expect(existsSync(join(file, '..', 'versions', 'v1.ts'))).toBe(true);
    expect(rfx(['rollback', name]).out).toContain('Restored');
    expect(readFileSync(file, 'utf8')).toBe(source);
  });

  it('rejects a change that stops doing what the recorded run did', () => {
    const { name, file, source } = saved();
    const dropped = source
      .split('\n')
      .filter((l) => !l.includes('git push'))
      .join('\n');
    expect(dropped).not.toBe(source);
    const r = rfx(['tweak', name, 'stop', 'pushing'], withFake(dropped));
    expect(r.code).toBe(1);
    expect(r.err).toContain('Rejected the change: run 1: no longer does');
    expect(readFileSync(file, 'utf8')).toBe(source);
  });

  it('gives Claude one more try when a change fails a check, with the reason', () => {
    const { name, file, source } = saved();
    // The first answer drops the push (fails the recorded run); the second keeps it.
    const bad = source
      .split('\n')
      .filter((l) => !l.includes('git push'))
      .join('\n');
    const good = source.replace(/\n {2}\},\n\}\);\s*$/, "\n    log('done');\n  },\n});\n");
    const withLog = (src: string) =>
      /run\(\{[^}]*\blog\b/.test(src) ? src : src.replace('async run({', 'async run({ log,');
    const a = join(home.dir, 'a.ts');
    const b = join(home.dir, 'b.ts');
    writeFileSync(a, bad);
    writeFileSync(b, withLog(good));
    const log = join(home.dir, 'tweak.log');
    const r = rfx(['tweak', name, 'print', 'done', 'at', 'the', 'end'], {
      REFLEX_NO_LLM: '',
      REFLEX_CLAUDE_BIN: FAKE_CLAUDE,
      REFLEX_FAKE_SOURCES: `${a};${b}`,
      REFLEX_FAKE_LOG: log,
    });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/Asking again: run 1: no longer does/);
    expect(r.err).toContain(`Tweaked ${name}`);
    expect(readFileSync(file, 'utf8')).toContain("log('done')");
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { prompt: string });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.prompt).toContain('An earlier attempt was rejected: run 1: no longer does');
  });

  it('asks before a change that lets the script do more, and says when nothing changed', () => {
    writeScript(
      'notes',
      `import { defineReflex } from '@aadharsh21/reflex/runtime';
export default defineReflex({
  name: 'notes',
  description: 'write notes',
  effects: ['read', 'local-write'],
  async run({ fs, step }) {
    await step('write', () => fs.write('N.md', 'x'));
  },
});
`,
    );
    const file = join(repo.dir, '.reflex', 'scripts', 'notes', 'script.ts');
    const original = readFileSync(file, 'utf8');
    const wider = original.replace(
      "effects: ['read', 'local-write']",
      "effects: ['read', 'local-write', 'external']",
    );
    const r = rfx(['tweak', 'notes', 'also', 'publish', 'it'], withFake(wider));
    expect(r.code).toBe(2);
    expect(r.err).toContain('This change lets notes do more: external. Run again with --yes');
    expect(readFileSync(file, 'utf8')).toBe(original);
    const ok = rfx(['tweak', 'notes', 'also', 'publish', 'it', '--yes'], withFake(wider));
    expect(ok.code, ok.err).toBe(0);
    expect(ok.err).toContain('no recorded runs to check against');
    expect(rfx(['tweak', 'notes', 'nothing'], withFake(wider)).err).toContain(
      'Claude found nothing to change',
    );
  });
});

describe('chains (M8)', () => {
  const head = "import { defineReflex, z } from '@aadharsh21/reflex/runtime';\n";
  function library() {
    writeFileSync(join(repo.dir, 'VERSION'), '1.2.3\n');
    writeScript(
      'get-version',
      `${head}export default defineReflex({
  name: 'get-version',
  description: 'read the version',
  output: z.object({ version: z.string() }),
  async run({ fs }) {
    return { version: (await fs.read('VERSION')).trim() };
  },
});
`,
    );
    writeScript(
      'make-notes',
      `${head}export default defineReflex({
  name: 'make-notes',
  description: 'write release notes',
  params: z.object({ version: z.string() }),
  output: z.object({ notes: z.string() }),
  async run({ fs, step, params }) {
    const notes = \`NOTES-\${params.version}.md\`;
    await step('write notes', () => fs.write(notes, \`# \${params.version}\\n\`));
    return { notes };
  },
});
`,
    );
    writeScript(
      'announce',
      `${head}export default defineReflex({
  name: 'announce',
  description: 'announce the notes',
  params: z.object({ notes: z.string(), channel: z.string() }),
  async run({ fs, step, params }) {
    await step('announce', () => fs.write('ANNOUNCE.txt', \`\${params.channel}: \${params.notes}\`));
  },
});
`,
    );
  }

  it('runs three scripts in order, passing outputs on, as one script', () => {
    library();
    const made = rfx(['chain', 'release', 'get-version', 'make-notes', 'announce']);
    expect(made.code, made.err).toBe(0);
    expect(made.out).toContain('Made chain release: get-version → make-notes → announce');
    expect(made.out).toContain(
      'passes get-version.version → make-notes, make-notes.notes → announce',
    );
    expect(made.out).toContain('rfx run release --channel <channel>');
    const r = rfx(['run', 'release', '--channel', 'dev']);
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(join(repo.dir, 'ANNOUNCE.txt'), 'utf8')).toBe('dev: NOTES-1.2.3.md');
    expect(r.err).toMatch(/run get-version[\s\S]*run make-notes[\s\S]*run announce/);
    // A chain is a script: the router and `rfx list` see it.
    expect(rfx(['list']).out).toContain('release');
    expect(rfx(['chain', 'loop', 'release', 'loop']).err).toContain('cannot run itself');
  });

  it('catches a type mismatch when the chain is made', () => {
    library();
    writeScript(
      'count',
      `${head}export default defineReflex({
  name: 'count',
  description: 'count releases',
  output: z.object({ version: z.number() }),
  run: () => ({ version: 3 }),
});
`,
    );
    const r = rfx(['chain', 'bad', 'count', 'make-notes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('make-notes needs "version" as string, but count returns it as number');
    expect(existsSync(join(repo.dir, '.reflex', 'scripts', 'bad'))).toBe(false);
  });

  it('fails a run whose script returns the wrong shape', () => {
    writeScript(
      'liar',
      `${head}export default defineReflex({
  name: 'liar',
  description: 'says it returns a version',
  output: z.object({ version: z.string() }),
  run: () => ({ version: 7 }),
});
`,
    );
    const r = rfx(['run', 'liar', '--no-heal']);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('The script returned the wrong shape');
  });

  it('holds the whole chain at an external step until it is confirmed', () => {
    library();
    writeScript(
      'push-it',
      `${head}export default defineReflex({
  name: 'push-it',
  description: 'push',
  params: z.object({ notes: z.string() }),
  effects: ['read', 'local-write', 'external'],
  async run({ sh, step }) {
    await step('push', () => sh\`git push -q origin HEAD\`);
  },
});
`,
    );
    rfx(['chain', 'ship', 'get-version', 'make-notes', 'push-it']);
    const before = git(repo.remote, 'rev-parse', 'main');
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'to ship');
    const r = rfx(['run', 'ship']);
    expect(r.err).toContain('held');
    expect(r.err).toContain('git push -q origin HEAD');
    expect(git(repo.remote, 'rev-parse', 'main')).toBe(before);
  });
});

describe('triggers (M8)', () => {
  const head = "import { defineReflex } from '@aadharsh21/reflex/runtime';\n";
  const stampScript = (name: string, file: string) =>
    `${head}export default defineReflex({
  name: '${name}',
  description: 'stamp ${file}',
  async run({ fs, step, sh }) {
    const last = await sh\`git log -1 --format=%s\`;
    await step('stamp', () => fs.write('${file}', last.stdout.trim()));
  },
});
`;
  async function waitFor(check: () => boolean, ms = 15_000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return check();
  }
  const commit = (msg: string) =>
    spawnSync('git', ['commit', '-q', '--allow-empty', '-m', msg], {
      cwd: repo.dir,
      env: env(),
      encoding: 'utf8',
    });

  it('runs a script from a git hook, and removes the hook block again', async () => {
    writeScript('stamp', stampScript('stamp', 'STAMP.txt'));
    const on = rfx(['on', 'git:post-commit', 'run', 'stamp']);
    expect(on.code, on.err).toBe(0);
    expect(on.out).toContain('installed in .git/hooks/post-commit');
    // Through the launcher, so the hook survives a plugin update (ADR 0034).
    expect(readFileSync(join(repo.dir, '.git', 'hooks', 'post-commit'), 'utf8')).toContain(
      `${home.dir.replace(/\\/g, '/')}/bin/rfx.mjs`,
    );
    commit('hello from git');
    // The file exists for a moment before its text is in it, so wait for the text.
    const stamp = join(repo.dir, 'STAMP.txt');
    await waitFor(() => existsSync(stamp) && readFileSync(stamp, 'utf8') !== '');
    expect(readFileSync(stamp, 'utf8')).toBe('hello from git');
    const id = (JSON.parse(rfx(['--json', 'triggers']).out) as { triggers: { id: string }[] })
      .triggers[0]!.id;
    rfx(['off', id]);
    expect(readFileSync(join(repo.dir, '.git', 'hooks', 'post-commit'), 'utf8')).not.toContain(
      'reflex',
    );
  });

  it('runs file and schedule triggers while rfx watch runs', async () => {
    writeScript('stamp', stampScript('stamp', 'STAMP.txt'));
    writeScript('tick', stampScript('tick', 'TICK.txt'));
    expect(rfx(['on', 'file:docs/**/*.md', 'run', 'stamp']).code).toBe(0);
    expect(rfx(['on', 'schedule:* * * * *', 'run', 'tick']).code).toBe(0);
    const watcher = spawn(process.execPath, [RFX, 'watch', '--for', '8'], {
      cwd: repo.dir,
      env: env(),
    });
    let log = '';
    watcher.stderr.on('data', (d) => {
      log += String(d);
    });
    // The schedule fires on the first tick; then change a matching file.
    expect(await waitFor(() => existsSync(join(repo.dir, 'TICK.txt')))).toBe(true);
    await new Promise((r) => setTimeout(r, 1500));
    mkdirSync(join(repo.dir, 'docs', 'guide'), { recursive: true });
    writeFileSync(join(repo.dir, 'docs', 'guide', 'intro.md'), '# hi');
    writeFileSync(join(repo.dir, 'notes.txt'), 'not a doc');
    expect(await waitFor(() => existsSync(join(repo.dir, 'STAMP.txt'))), log).toBe(true);
    // The script writes its file before it exits, and the watcher logs only after that.
    const stamped = 'file:docs/**/*.md → stamp: ok';
    await waitFor(() => log.includes(stamped));
    if (watcher.exitCode === null && watcher.signalCode === null) {
      // Windows can't delete the repository while the watcher still runs in it.
      const exited = new Promise((r) => watcher.once('exit', r));
      watcher.kill();
      await exited;
    }
    expect(log).toContain('schedule:* * * * * → tick: ok');
    expect(log).toContain(stamped);
  });

  it('runs claude:stop triggers from the Stop hook', async () => {
    writeScript('stamp', stampScript('stamp', 'STOP.txt'));
    rfx(['on', 'claude:stop', 'run', 'stamp']);
    spawnSync(process.execPath, [HOOK, 'stop'], {
      input: JSON.stringify({
        session_id: 'stop-trigger',
        cwd: repo.dir,
        last_assistant_message: 'done',
      }),
      env: env({ REFLEX_NO_BACKGROUND: '' }),
    });
    expect(await waitFor(() => existsSync(join(repo.dir, 'STOP.txt')))).toBe(true);
  });

  it('holds an unattended external effect instead of running it, and says so once', async () => {
    writeScript(
      'push-it',
      `${head}export default defineReflex({
  name: 'push-it',
  description: 'push',
  effects: ['read', 'local-write', 'external'],
  async run({ sh, step }) {
    await step('push', () => sh\`git push -q origin HEAD\`);
  },
});
`,
    );
    rfx(['on', 'git:post-commit', 'run', 'push-it']);
    const before = git(repo.remote, 'rev-parse', 'main');
    commit('do not push me');
    const logFile = join(home.dir, 'triggers.log');
    expect(
      await waitFor(() => existsSync(logFile) && readFileSync(logFile, 'utf8').includes('"held"')),
    ).toBe(true);
    expect(git(repo.remote, 'rev-parse', 'main')).toBe(before);
    expect(rfx(['triggers']).out).toMatch(
      /waiting: push-it \(from git:post-commit\) wants to git push -q origin HEAD\. Finish it: rfx resume run_\S+ --yes/,
    );
    const notifyOnce = () =>
      spawnSync(process.execPath, [HOOK, 'notify'], {
        input: JSON.stringify({ session_id: 'n', cwd: repo.dir }),
        env: env(),
        encoding: 'utf8',
      }).stdout;
    expect(notifyOnce()).toContain(
      'push-it (from git:post-commit) is waiting to git push -q origin HEAD',
    );
    expect(notifyOnce()).toBe('');
  });

  it('explains bad events', () => {
    writeScript('stamp', stampScript('stamp', 'X.txt'));
    expect(rfx(['on', 'schedule:61 * * * *', 'run', 'stamp']).err).toContain(
      'schedule: bad minute "61"',
    );
    expect(rfx(['on', 'git:pre-rebase', 'run', 'stamp']).err).toContain(
      'Git trigger must be one of',
    );
    expect(rfx(['on', 'claude:stop', 'run', 'missing']).err).toContain('No script named "missing"');
  });
});

describe('next-step suggestions (M8)', () => {
  it('offers what you usually run next, and stops when dismissed', () => {
    const script = (name: string) => `import { defineReflex } from '@aadharsh21/reflex/runtime';
export default defineReflex({ name: '${name}', description: '${name}', run() {} });
`;
    writeScript('build', script('build'));
    writeScript('deploy', script('deploy'));
    for (let i = 0; i < 3; i++) {
      rfx(['run', 'build']);
      rfx(['run', 'deploy']);
    }
    const r = rfx(['run', 'build']);
    expect(r.err).toContain('You usually run deploy next (3 of the last 3 times): rfx run deploy');
    expect(rfx(['dismiss-next', 'build', 'deploy']).out).toContain(
      'will not suggest deploy after build',
    );
    expect(rfx(['run', 'build']).err).not.toContain('You usually run');
  });
});

describe('built-in scripts', () => {
  const on = { REFLEX_NO_BUILTINS: '' };
  const prompt = (text: string, session = 'sess-builtin') => {
    const r = spawnSync(process.execPath, [HOOK, 'user-prompt-submit'], {
      input: JSON.stringify({ session_id: session, cwd: repo.dir, prompt: text }),
      env: env(on),
      encoding: 'utf8',
      timeout: 60_000,
    });
    return r.stdout ? (JSON.parse(r.stdout) as HookOut) : null;
  };

  it('lists them, and says which apply here', () => {
    const r = rfx(['builtins'], on);
    expect(r.code).toBe(0);
    for (const name of ['check', 'commit', 'release', 'log-summary', 'organize'])
      expect(r.out).toContain(name);
    expect(r.out).toMatch(/ci-failure\s+(?:ready|needs the gh command)/);
    expect(rfx(['list'], on).out).toMatch(
      /Built in \(20\): affected-tests, catch-up, changelog, check/,
    );
  });

  it('runs one from a Claude Code prompt with no model call, and holds before a push', () => {
    writeFileSync(join(repo.dir, 'notes.txt'), 'hello\n');
    const out = prompt('rfx commit --message "add notes" --push')!;
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('commit paused before an external effect');
    expect(git(repo.dir, 'log', '-1', '--format=%s')).toBe('add notes');
    const before = git(repo.remote, 'rev-parse', 'main');
    expect(prompt('rfx yes')!.reason).toMatch(/✓ commit done/);
    expect(git(repo.remote, 'rev-parse', 'main')).not.toBe(before);
  });

  it('offers a clear but uncertain match for a one-word yes', () => {
    const out = prompt('rfx refresh the changelog please')!;
    expect(out.reason).toMatch(/Did you mean rfx changelog\?/);
    expect(out.reason).toContain('Reply `rfx yes` to run it.');
    expect(prompt('rfx yes')!.reason).toMatch(/✓ changelog done/);
    expect(readFileSync(join(repo.dir, 'CHANGELOG.md'), 'utf8')).toContain('- Add x');
  });

  it('gives way to your own script of the same name, and can be ejected, changed back and turned off', () => {
    writeScript(
      'check',
      `import { defineReflex } from '@aadharsh21/reflex/runtime';
export default defineReflex({ name: 'check', description: 'my own checks', run: ({ log }) => log('mine') });
`,
    );
    expect(rfx(['run', 'check'], on).err).toContain('mine');
    expect(rfx(['rm', 'check', '--yes'], on).code).toBe(0);
    expect(rfx(['eject', 'standup'], on).out).toMatch(/Copied standup to .*standup[\\/]script\.ts/);
    expect(rfx(['list'], on).out).toMatch(/standup\s+global/);
    expect(rfx(['rm', 'standup', '--yes'], on).code).toBe(0);
    expect(rfx(['rm', 'standup', '--yes'], on).err).toMatch(/built in and cannot be deleted/);
    expect(rfx(['builtins', 'off', 'standup'], on).out).toBe('Built-in standup is off.\n');
    expect(rfx(['list'], on).out).not.toMatch(/standup/);
    expect(rfx(['builtins', 'on'], on).out).toBe('Built-in scripts are on.\n');
  });

  it('is not offered where it cannot work, and says why when run anyway', () => {
    const outside = tempDir();
    try {
      const r = rfx(['run', 'commit'], on, outside.dir);
      expect(r.code).toBe(2);
      expect(r.err).toContain('commit needs a git repository, which is not here.');
      expect(rfx(['commit', 'my', 'changes'], on, outside.dir).out).not.toContain(
        'Did you mean rfx commit',
      );
    } finally {
      outside.cleanup();
    }
  });
});

describe('a translation key added with the Edit tool (live runs of 2026-12-31)', () => {
  const LANGS = {
    en: ['Home', 'Settings', 'Your cart is empty', 'Check out'],
    es: ['Inicio', 'Ajustes', 'Tu carrito está vacío', 'Pagar'],
    fr: ['Accueil', 'Paramètres', 'Votre panier est vide', 'Payer'],
  };
  type Lang = keyof typeof LANGS;
  const file = (l: string) => join(repo.dir, 'src', 'locales', `${l}.json`);
  const texts = (l: string) => JSON.parse(readFileSync(file(l), 'utf8'));
  const ask = (key: string, text: string) =>
    `add a translation key ${key} with the text "${text}" to every language file`;

  function start() {
    mkdirSync(join(repo.dir, 'src', 'locales'), { recursive: true });
    for (const [l, [home, settings, empty, checkout]] of Object.entries(LANGS))
      writeFileSync(
        file(l),
        `${JSON.stringify({ nav: { home, settings }, cart: { empty, checkout } }, null, 2)}\n`,
      );
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-qm', 'start');
  }

  /** What Claude did: one Edit per file, after the last entry of the section. */
  function addByHand(key: string, text: string, order: Lang[], translate = (t: string) => t) {
    const session = `sess-edit-${tagRuns++}`;
    const send = (event: string, payload: Record<string, unknown>) =>
      spawnSync(process.execPath, [HOOK, event], {
        input: JSON.stringify({ session_id: session, cwd: repo.dir, ...payload }),
        env: env(),
      });
    const [section, leaf] = key.split('.') as ['nav' | 'cart', string];
    send('user-prompt-submit', { prompt: ask(key, text) });
    if (section === 'nav')
      send('post-tool-use', {
        tool_name: 'Bash',
        tool_input: { command: `cd "${join(repo.dir, 'src', 'locales')}" && head -c 40 en.json` },
        tool_response: { stdout: readFileSync(file('en'), 'utf8').slice(0, 40) },
      });
    for (const l of order) {
      const originalFile = readFileSync(file(l), 'utf8');
      const [last, lastText] = Object.entries(JSON.parse(originalFile)[section]).at(-1)!;
      const old_string = `    "${last}": "${lastText}"`;
      const new_string = `${old_string},\n    "${leaf}": ${JSON.stringify(l === 'en' ? text : translate(text))}`;
      writeFileSync(file(l), originalFile.replace(old_string, new_string));
      send('post-tool-use', {
        tool_name: 'Edit',
        tool_input: { file_path: file(l), old_string, new_string },
        tool_response: { filePath: file(l), originalFile },
      });
    }
    send('stop', { last_assistant_message: 'Done.' });
    git(repo.dir, 'commit', '-qam', `add ${key}`);
  }

  it('saves one run with the key and the text as parameters', () => {
    start();
    addByHand('cart.promo', 'Add promo code', ['en', 'es', 'fr']);
    const saved = rfx(['save', '--no-llm']);
    expect(saved.code, saved.out + saved.err).toBe(0);
    // Another section, a key longer than a file extension, and quotes in the text.
    const text = 'Say \\"hi\\", don\'t wait';
    const ran = rfx([ask('nav.shipping', text)]);
    expect(ran.code, ran.out + ran.err).toBe(0);
    for (const l of Object.keys(LANGS)) {
      expect(texts(l).nav.shipping).toBe('Say "hi", don\'t wait');
      expect(texts(l).cart.promo).toBe('Add promo code');
      expect(readFileSync(file(l), 'utf8').match(/"promo"/g)).toHaveLength(1);
    }
    // The same request again changes nothing and says why.
    const before = readFileSync(file('en'), 'utf8');
    const again = rfx([ask('nav.shipping', text)]);
    expect(again.code).not.toBe(0);
    expect(again.out + again.err).toContain('already there');
    expect(readFileSync(file('en'), 'utf8')).toBe(before);
  });

  it('saves two runs that edited other sections, in another order', () => {
    start();
    addByHand('cart.promo', 'Add promo code', ['en', 'es', 'fr']);
    addByHand('nav.orders', 'Your orders', ['en', 'fr', 'es']);
    const [{ id }] = JSON.parse(rfx(['--json', 'suggest']).out) as [{ id: string }];
    const accepted = rfx(['accept', id, '--no-llm']);
    expect(accepted.code, accepted.out + accepted.err).toBe(0);
    expect(accepted.out).toMatch(/verified 2\/2 episodes/);
    const ran = rfx([ask('cart.shipping', 'Free shipping')]);
    expect(ran.code, ran.out + ran.err).toBe(0);
    for (const l of Object.keys(LANGS)) expect(texts(l).cart.shipping).toBe('Free shipping');
  });

  it('does not save texts Claude translated itself', () => {
    start();
    addByHand('cart.promo', 'Add promo code', ['en', 'es', 'fr'], (t) => `${t} (translated)`);
    const saved = rfx(['save', '--no-llm']);
    expect(saved.code).not.toBe(0);
    expect(saved.out + saved.err).toContain('Claude wrote the text it put in src/locales/es.json');
  });
});

it('reports a program that crashes, even when a later command in the step works', () => {
  mkdirSync(join(repo.dir, 'locales'));
  writeFileSync(join(repo.dir, 'locales/en.json'), '{}\n');
  git(repo.dir, 'add', '-A');
  git(repo.dir, 'commit', '-qm', 'start');
  const prompt = (key: string) => `set the translation key ${key} with a small program`;
  shellRun(prompt('cart.promo'), [
    `node -e "const fs=require('fs');const p='locales/en.json';const j=JSON.parse(fs.readFileSync(p,'utf8'));j['cart.promo']=1;fs.writeFileSync(p,JSON.stringify(j))"; git diff --stat`,
  ]);
  git(repo.dir, 'commit', '-qam', 'one');
  const saved = rfx(['save', '--no-llm']);
  expect(saved.code, saved.out + saved.err).toBe(0);
  writeFileSync(join(repo.dir, 'locales/en.json'), 'not json');
  const ran = rfx([prompt('cart.total')]);
  expect(ran.code, ran.out).not.toBe(0);
});

it('saves a run where a step relies on the folder an earlier step went to (live run of 2026-12-31)', () => {
  const folder = join(repo.dir, 'src', 'locales');
  const langs = ['en', 'de', 'es', 'fr'];
  const cart = (l: string) => JSON.parse(readFileSync(join(folder, `${l}.json`), 'utf8')).cart;
  mkdirSync(folder, { recursive: true });
  for (const l of langs)
    writeFileSync(
      join(folder, `${l}.json`),
      `${JSON.stringify({ nav: { home: 'Home' }, cart: { empty: 'Empty' } }, null, 2)}\n`,
    );
  git(repo.dir, 'add', '-A');
  git(repo.dir, 'commit', '-qm', 'start');
  const ask = (key: string, text: string) =>
    `Add a translation key cart.${key} with the text "${text}" to every language file. Use the English text in all of them.`;
  const program = `node -e '
const fs=require("fs");
for(const f of ["en","de","es","fr"]){
  const p=f+".json";const j=JSON.parse(fs.readFileSync(p,"utf8"));
  j.cart.promo="Add promo code";
  fs.writeFileSync(p,JSON.stringify(j,null,2)+"\\n");
}'`;
  const send = (event: string, cwd: string, payload: Record<string, unknown>) =>
    spawnSync(process.execPath, [HOOK, event], {
      input: JSON.stringify({ session_id: 'sess-folder', cwd, ...payload }),
      env: env(),
    });
  // The hook's cwd is the shell's folder after the command.
  let at = repo.dir;
  const bash = (command: string, then: string) => {
    const r = execBashSync(command, at);
    at = then;
    send(r.exitCode === 0 ? 'post-tool-use' : 'post-tool-use-failure', at, {
      tool_name: 'Bash',
      tool_input: { command },
      ...(r.exitCode === 0
        ? { tool_response: { stdout: r.stdout, stderr: r.stderr } }
        : { error: `Exit code ${r.exitCode}\n${r.stderr}` }),
    });
    return r.exitCode;
  };
  send('user-prompt-submit', repo.dir, { prompt: ask('promo', 'Add promo code') });
  expect(bash('cd src/locales && head -c 600 en.json && echo ---- && ls', folder)).toBe(0);
  expect(bash(`cd src/locales && ${program} && tail -8 fr.json`, folder)).not.toBe(0);
  expect(bash(`${program} && grep -n promo *.json`, folder)).toBe(0);
  send('stop', folder, { last_assistant_message: 'Added cart.promo to all four files.' });
  git(repo.dir, 'commit', '-qam', 'add cart.promo');

  const saved = rfx(['save', '--no-llm']);
  expect(saved.code, saved.out + saved.err).toBe(0);
  const ran = rfx([ask('shipping', 'Free shipping')]);
  expect(ran.code, ran.out + ran.err).toBe(0);
  for (const l of langs)
    expect(cart(l)).toEqual({
      empty: 'Empty',
      promo: 'Add promo code',
      shipping: 'Free shipping',
    });
});

it('writes a value into a small program as text, never as code', () => {
  const file = join(repo.dir, 'en.json');
  writeFileSync(file, '{ "cart": {} }\n');
  git(repo.dir, 'add', '-A');
  git(repo.dir, 'commit', '-qm', 'start');
  const ask = (key: string, text: string) =>
    `add the translation key ${key} with the text "${text}" to the main file`;
  const program = (key: string, text: string) =>
    `node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("en.json","utf8"));j.${key}="${text}";fs.writeFileSync("en.json",JSON.stringify(j))'`;
  shellRun(ask('cart.promo', 'Promo'), [program('cart.promo', 'Promo')]);
  git(repo.dir, 'commit', '-qam', 'one');
  const saved = rfx(['save', '--no-llm']);
  expect(saved.code, saved.out + saved.err).toBe(0);
  const [{ name }] = JSON.parse(rfx(['--json', 'list']).out) as [{ name: string }];
  const run = (key: string) => rfx(['run', name, '--key', key, '--text', 'x']);
  const cart = () => JSON.parse(readFileSync(file, 'utf8')).cart;

  // A key that is not a name in JavaScript is still a key.
  const hyphen = run('cart.free-shipping');
  expect(hyphen.code, hyphen.out + hyphen.err).toBe(0);
  expect(cart()).toEqual({ promo: 'Promo', 'free-shipping': 'x' });
  // Code in a key does not run: 1.2.2 reported success for the first one.
  for (const key of [
    'cart.x=1;process.exit(0);j.y',
    'cart.x=1;fs.writeFileSync(`made.txt`,`x`);j.y',
  ]) {
    expect(run(key).code, key).not.toBe(0);
    expect(existsSync(join(repo.dir, 'made.txt'))).toBe(false);
    expect(cart()).toEqual({ promo: 'Promo', 'free-shipping': 'x' });
  }
});

it('keeps backslashes in a value, so that they cannot undo its escapes', () => {
  const file = join(repo.dir, 'en.json');
  writeFileSync(file, '{}\n');
  git(repo.dir, 'add', '-A');
  git(repo.dir, 'commit', '-qm', 'start');
  const ask = (key: string, text: string) =>
    `add the translation key ${key} with the text "${text}" to the main file`;
  const program = (key: string, text: string) =>
    `for l in en; do node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync('$l.json','utf8'));j['${key}']='${text}';fs.writeFileSync('$l.json',JSON.stringify(j))"; done`;
  shellRun(ask('cart.promo', 'Promo'), [program('cart.promo', 'Promo')]);
  git(repo.dir, 'commit', '-qam', 'one');
  const saved = rfx(['save', '--no-llm']);
  expect(saved.code, saved.out + saved.err).toBe(0);
  const [{ name }] = JSON.parse(rfx(['--json', 'list']).out) as [{ name: string }];
  // On Windows, Git Bash halved the backslashes: the second text ran as code in 1.2.4.
  for (const text of ['C:\\new\\', "x\\';fs.writeFileSync(`made.txt`,`x`);//", 'a\\\\b']) {
    const r = rfx(['run', name, '--key', 'cart.x', '--text', text]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      'cart.promo': 'Promo',
      'cart.x': text,
    });
    expect(existsSync(join(repo.dir, 'made.txt'))).toBe(false);
  }
});
