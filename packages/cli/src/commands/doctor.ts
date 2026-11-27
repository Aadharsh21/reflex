import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { homePaths, INTERNAL_ENV } from '@reflex/core/home';
import { findBash } from '@reflex/runtime/shell';
import { type Ctx, distFile } from '../env.ts';
import { ago, c } from '../format.ts';

export type CheckStatus = 'pass' | 'warn' | 'fail';
export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: 15_000,
    env: env ?? process.env,
    // npm-style shims on Windows are .cmd files, which need a shell to start.
    shell: process.platform === 'win32',
  });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

export function checkNode(version = process.versions.node): Check {
  const major = Number(version.split('.')[0]);
  return major >= 24
    ? { name: 'Node.js', status: 'pass', detail: `v${version}` }
    : {
        name: 'Node.js',
        status: 'fail',
        detail: `v${version} is too old`,
        fix: 'Install Node.js 24 LTS or newer.',
      };
}

function checkClaude(): Check {
  const r = run('claude', ['--version']);
  if (!r.ok) {
    return {
      name: 'Claude Code',
      status: 'fail',
      detail: 'not found on PATH',
      fix: 'Install Claude Code: https://code.claude.com/docs',
    };
  }
  return { name: 'Claude Code', status: 'pass', detail: r.out.split('\n')[0] ?? r.out };
}

export function checkPluginEnabled(
  settingsPath = join(homedir(), '.claude', 'settings.json'),
): Check {
  const name = 'Plugin enabled';
  try {
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      enabledPlugins?: Record<string, boolean>;
    };
    const key = Object.keys(settings.enabledPlugins ?? {}).find(
      (k) => k === 'reflex' || k.startsWith('reflex@'),
    );
    if (key && settings.enabledPlugins?.[key]) return { name, status: 'pass', detail: key };
  } catch {
    // no settings file yet
  }
  return {
    name,
    status: 'warn',
    detail: 'reflex is not in enabledPlugins (fine if you start Claude with --plugin-dir)',
    fix: 'claude plugin marketplace add Aadharsh21/Reflex, then claude plugin install reflex',
  };
}

/** Run the real hook bundle on a synthetic event and confirm it lands in the journal. */
export function checkHooks(env: NodeJS.ProcessEnv): Check {
  const name = 'Hooks write journals';
  const paths = homePaths(env);
  const session = `rfx-doctor-${process.pid}-${Date.now()}`;
  const hook = distFile('hook.mjs');
  if (!existsSync(hook))
    return {
      name,
      status: 'fail',
      detail: `missing ${hook}`,
      fix: 'Reinstall the plugin, or run pnpm build.',
    };
  const r = spawnSync(process.execPath, [hook, 'user-prompt-submit'], {
    input: JSON.stringify({ session_id: session, cwd: paths.root, prompt: 'rfx doctor test' }),
    encoding: 'utf8',
    env: { ...env, [INTERNAL_ENV]: '' },
    timeout: 10_000,
  });
  const file = join(paths.journal, `${session}.jsonl`);
  const wrote = existsSync(file);
  rmSync(file, { force: true });
  if (r.status !== 0 || !wrote) {
    return {
      name,
      status: 'fail',
      detail: `hook exited ${r.status}: ${r.stderr.trim()}`,
      fix: `See ${join(paths.root, 'hook-errors.log')}`,
    };
  }
  let last = '';
  try {
    const files = readdirSync(paths.journal).filter((f) => f.endsWith('.jsonl'));
    const newest = Math.max(0, ...files.map((f) => statSync(join(paths.journal, f)).mtimeMs));
    last = newest > 0 ? `; last real capture ${ago(newest)}` : '; no real sessions captured yet';
  } catch {
    last = '; no real sessions captured yet';
  }
  return { name, status: 'pass', detail: `test event journaled${last}` };
}

export function checkBash(): Check {
  const bash = findBash();
  if (bash)
    return {
      name: process.platform === 'win32' ? 'Git Bash' : 'Bash',
      status: 'pass',
      detail: bash,
    };
  return process.platform === 'win32'
    ? {
        name: 'Git Bash',
        status: 'fail',
        detail: 'not found; scripts replay recorded Bash commands through it',
        fix: 'Install Git for Windows (https://git-scm.com/download/win) or set CLAUDE_CODE_GIT_BASH_PATH.',
      }
    : { name: 'Bash', status: 'fail', detail: 'bash not found', fix: 'Install bash.' };
}

export function checkHome(env: NodeJS.ProcessEnv): Check {
  const p = homePaths(env);
  try {
    mkdirSync(p.root, { recursive: true });
    accessSync(p.root, constants.W_OK);
  } catch {
    return {
      name: 'REFLEX_HOME',
      status: 'fail',
      detail: `${p.root} is not writable`,
      fix: 'Fix permissions or set REFLEX_HOME.',
    };
  }
  if (existsSync(p.pausedFlag)) {
    return {
      name: 'REFLEX_HOME',
      status: 'warn',
      detail: `${p.root} (capture is paused)`,
      fix: 'rfx resume',
    };
  }
  return { name: 'REFLEX_HOME', status: 'pass', detail: p.root };
}

function checkDaemon(env: NodeJS.ProcessEnv): Check {
  const p = homePaths(env);
  return existsSync(p.daemon)
    ? { name: 'Daemon', status: 'pass', detail: 'running' }
    : {
        name: 'Daemon',
        status: 'pass',
        detail: 'not running (optional; routing falls back to lexical matching)',
      };
}

function checkHoleBackend(env: NodeJS.ProcessEnv, live: boolean): Check {
  const name = 'claude -p for AI holes';
  if (!live) {
    return {
      name,
      status: 'warn',
      detail: 'not checked (costs a tiny call)',
      fix: 'rfx doctor --live',
    };
  }
  const r = run(
    'claude',
    [
      '-p',
      'Reply with the word ok.',
      '--model',
      'haiku',
      '--max-turns',
      '1',
      '--tools',
      '',
      '--output-format',
      'json',
      '--no-session-persistence',
    ],
    {
      ...env,
      [INTERNAL_ENV]: '1',
    },
  );
  try {
    const j = JSON.parse(r.out) as { is_error?: boolean; result?: string };
    if (!j.is_error)
      return { name, status: 'pass', detail: `answered: ${String(j.result).slice(0, 40)}` };
    return {
      name,
      status: 'fail',
      detail: String(j.result),
      fix: 'Run `claude` once and sign in.',
    };
  } catch {
    return {
      name,
      status: 'fail',
      detail: r.out.slice(0, 120) || 'no output',
      fix: 'Run `claude` once and sign in.',
    };
  }
}

export function doctor(ctx: Ctx, opts: { live?: boolean } = {}): number {
  const checks: Check[] = [
    checkNode(),
    checkClaude(),
    checkPluginEnabled(),
    checkHooks(ctx.env),
    checkBash(),
    checkHome(ctx.env),
    checkDaemon(ctx.env),
    checkHoleBackend(ctx.env, opts.live === true),
  ];
  if (ctx.json) {
    ctx.out(JSON.stringify(checks, null, 2));
  } else {
    for (const ch of checks) {
      const tag =
        ch.status === 'pass'
          ? c.green('pass')
          : ch.status === 'warn'
            ? c.yellow('warn')
            : c.red('fail');
      ctx.out(`${tag}  ${ch.name.padEnd(24)} ${ch.detail}`);
      if (ch.fix && ch.status !== 'pass') ctx.out(`      ${c.dim(`fix: ${ch.fix}`)}`);
    }
  }
  return checks.some((ch) => ch.status === 'fail') ? 1 : 0;
}
