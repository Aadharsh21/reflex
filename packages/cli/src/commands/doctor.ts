import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { importOffer } from '@reflex/capture/offer';
import { homePaths, INTERNAL_ENV } from '@reflex/core/home';
import {
  claudeCli,
  createHoleBackend,
  type HoleCall,
  type LlmBackend,
  resolveClaude,
} from '@reflex/llm';
import { findBash } from '@reflex/runtime/shell';
import { type Ctx, distFile, VERSION } from '../env.ts';
import { ago, c, clip, table } from '../format.ts';
import { launcherDir, pathCommand, rfxOnPath, writeLauncher } from '../launcher.ts';

export type CheckStatus = 'pass' | 'warn' | 'fail';
export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

function run(args: string[], env?: NodeJS.ProcessEnv): { ok: boolean; out: string } {
  const bin = resolveClaude();
  const r = spawnSync(bin.command, [...bin.args, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env: env ?? process.env,
    windowsHide: true,
  });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

/** Node 22.18 is the first 22.x that runs TypeScript scripts without a flag (ADR 0041). */
export function checkNode(version = process.versions.node): Check {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major >= 24 || (major === 22 && minor >= 18)
    ? { name: 'Node.js', status: 'pass', detail: `v${version}` }
    : {
        name: 'Node.js',
        status: 'fail',
        detail: `v${version} is not supported`,
        fix: 'Install Node.js 24 LTS (22.18 or newer in the 22 line also works).',
      };
}

function checkClaude(): Check {
  const r = run(['--version']);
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
  file = distFile('rfx.mjs'),
): Check {
  const name = 'Plugin enabled';
  // Added on claude.ai: Claude Code syncs it and keeps no entry in settings.json.
  if (/[\\/]plugins[\\/]synced[\\/]/.test(file))
    return { name, status: 'pass', detail: 'synced from claude.ai' };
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
    fix: 'claude plugin marketplace add Aadharsh21/reflex, then claude plugin install reflex@reflex',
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

/** A terminal can find another `rfx` first: an old clone, or a plugin version since replaced. */
export function checkTerminal(env: NodeJS.ProcessEnv, version = VERSION): Check {
  const name = 'rfx in a terminal';
  const found = rfxOnPath(env);
  if (!found)
    return { name, status: 'pass', detail: 'not on PATH (optional: rfx doctor --terminal)' };
  if (found.dir === resolve(launcherDir(env)))
    return { name, status: 'pass', detail: `${found.dir} (follows plugin updates)` };
  if (found.version !== null && found.version !== version)
    return {
      name,
      status: 'warn',
      detail: `PATH finds ${found.version} in ${found.dir}, but this is ${version}`,
      fix: `rfx doctor --terminal, then take ${found.dir} off your PATH`,
    };
  return { name, status: 'pass', detail: found.dir };
}

/** `rfx doctor --terminal`: write the launcher and say how to put it on PATH. */
function setUpTerminal(ctx: Ctx): number {
  writeLauncher(ctx.env);
  const dir = launcherDir(ctx.env);
  const command = pathCommand(dir);
  if (ctx.json) {
    ctx.out(JSON.stringify({ dir, command }, null, 2));
    return 0;
  }
  ctx.out(`${c.green('✓')} ${dir} has an rfx that always starts the installed plugin version.`);
  const found = rfxOnPath(ctx.env);
  if (found?.dir === resolve(dir)) {
    ctx.out('It is already first on your PATH.');
    return 0;
  }
  ctx.out(
    `Put it first on your PATH once, then open a new terminal${process.platform === 'win32' ? ' (PowerShell)' : ''}:\n  ${command}`,
  );
  if (found) ctx.out(`Then take ${found.dir} off your PATH, so nothing finds it instead.`);
  return 0;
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

async function checkHoleBackend(live: boolean): Promise<Check> {
  const name = 'claude -p for AI holes';
  if (!live) {
    return {
      name,
      status: 'warn',
      detail: 'not checked (costs a tiny call)',
      fix: 'rfx doctor --live',
    };
  }
  try {
    const r = await claudeCli({
      prompt: 'Reply with the word ok.',
      system: 'Reply with one word.',
      maxBudgetUsd: 0.02,
      timeoutMs: 60_000,
    });
    return {
      name,
      status: 'pass',
      detail: `answered "${r.text.slice(0, 20)}" for $${r.usage.costUsd.toFixed(4)}`,
    };
  } catch (err) {
    return {
      name,
      status: 'fail',
      detail: (err as Error).message.split('\n')[0] ?? 'failed',
      fix: 'Run `claude` once and sign in.',
    };
  }
}

/**
 * Live smoke test of every AI hole type (5 small haiku calls, no cache), with what each
 * cost and how many input tokens were overhead beyond the question itself (F7.1, F7.2).
 */
export async function holeSmoke(ctx: Ctx): Promise<number> {
  const cases: HoleCall[] = [
    { kind: 'write', name: 'commit message', input: 'diff: renamed util.ts to helpers.ts' },
    {
      kind: 'choose',
      name: 'which test failed first',
      options: ['unit', 'e2e'],
      input: 'e2e: 3 failed',
    },
    {
      kind: 'judge',
      name: 'does this diff change the public API',
      input: '- export function a()\n+ export function b()',
    },
    {
      kind: 'extract',
      name: 'version',
      input: 'Released v2.4.1 on Monday.',
      schema: {
        type: 'object',
        properties: { version: { type: 'string' } },
        required: ['version'],
      },
    },
    { kind: 'fix', name: 'json', input: '{"a": 1,}' },
  ];
  const cacheDir = mkdtempSync(join(tmpdir(), 'reflex-holes-'));
  const rows: string[][] = [];
  let total = 0;
  let failed = false;
  try {
    for (const call of cases) {
      const prompts: number[] = [];
      const llm: LlmBackend = (req) => {
        prompts.push(
          Math.ceil(
            (req.system.length + req.prompt.length + JSON.stringify(req.schema ?? {}).length) / 4,
          ),
        );
        return claudeCli(req);
      };
      const backend = createHoleBackend({
        llm,
        cacheDir,
        scope: `smoke-${Date.now()}`,
        retries: 0,
      });
      try {
        const r = await backend(call);
        const u = r.usage!;
        total += u.costUsd;
        rows.push([
          call.kind,
          clip(JSON.stringify(r.answer), 40),
          String(u.inputTokens),
          String(u.outputTokens),
          String(Math.max(0, u.inputTokens - (prompts[0] ?? 0))),
          `$${u.costUsd.toFixed(4)}`,
        ]);
      } catch (err) {
        failed = true;
        rows.push([
          call.kind,
          c.red((err as Error).message.split('\n')[0] ?? 'failed'),
          '',
          '',
          '',
          '',
        ]);
      }
    }
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
  if (ctx.json) ctx.out(JSON.stringify({ rows, totalUsd: total }, null, 2));
  else {
    ctx.out(table([['HOLE', 'ANSWER', 'IN', 'OUT', 'OVERHEAD', 'COST'].map(c.dim), ...rows]));
    ctx.out(
      c.dim(
        `Total $${total.toFixed(4)}. Overhead: input tokens beyond the question (about 4 characters per token).`,
      ),
    );
  }
  if (failed && rows.some((r) => /could not start claude/.test(r[1] ?? '')))
    ctx.out(
      `Reflex could not find Claude Code (tried ${resolveClaude().command}). Find it with \`Get-Command claude\` (PowerShell) or \`which claude\`, then set REFLEX_CLAUDE_BIN to that path.`,
    );
  return failed ? 1 : 0;
}

export async function doctor(
  ctx: Ctx,
  opts: { live?: boolean; holes?: boolean; terminal?: boolean } = {},
): Promise<number> {
  if (opts.holes) return holeSmoke(ctx);
  if (opts.terminal) return setUpTerminal(ctx);
  const checks: Check[] = [
    checkNode(),
    checkClaude(),
    checkPluginEnabled(),
    checkHooks(ctx.env),
    checkBash(),
    checkHome(ctx.env),
    checkTerminal(ctx.env),
    checkDaemon(ctx.env),
    await checkHoleBackend(opts.live === true),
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
  const failed = checks.some((ch) => ch.status === 'fail');
  const offer = failed || ctx.json ? null : importOffer(ctx.env);
  if (offer) ctx.out(`\n${c.bold('Next:')} ${offer}`);
  return failed ? 1 : 0;
}
