import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '@reflex/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';

const RFX = fileURLToPath(new URL('../../plugin/dist/rfx.mjs', import.meta.url));
const HOOK = fileURLToPath(new URL('../../plugin/dist/hook.mjs', import.meta.url));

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
    ...extra,
  };
}

function rfx(args: string[], extra: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [RFX, ...args], {
    cwd: repo.dir,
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
    expect(unknown.err).toContain('rfx run <name>');
  });
});

describe('rfx library and runs', () => {
  it('creates, lists, runs and removes a hand-written script', () => {
    const created = rfx(['new', 'hello', '-d', "Say hello and show the tree's status"]);
    expect(created.code, created.err).toBe(0);
    expect(existsSync(join(repo.dir, '.reflex', 'scripts', 'hello', 'script.ts'))).toBe(true);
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
    expect(rfx(['list']).out).toContain('No scripts yet');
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
