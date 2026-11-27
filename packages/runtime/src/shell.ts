import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { quoteArg } from '@reflex/core/bash';

/** Result of a shell command. */
export interface ShResult {
  /** The exact Bash command that ran (after interpolation and quoting). */
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  /** True when the command was not executed (dry run, or an external effect during verify). */
  stubbed?: boolean;
}

let cachedBash: string | null | undefined;

function onPath(exe: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, exe);
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Locate the Bash that recorded commands should run under. Claude Code runs its Bash tool
 * through Git Bash on Windows, so replay does the same. WSL's `System32\bash.exe` is never used:
 * it runs commands in a different OS.
 */
export function findBash(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): string | null {
  if (cachedBash !== undefined && env === process.env && platform === process.platform)
    return cachedBash;
  let found: string | null = null;
  const override = env.CLAUDE_CODE_GIT_BASH_PATH ?? env.REFLEX_BASH;
  if (override && existsSync(override)) found = override;
  else if (platform === 'win32') {
    const candidates: string[] = [];
    const git = onPath('git.exe');
    if (git)
      candidates.push(
        join(dirname(git), '..', 'bin', 'bash.exe'),
        join(dirname(git), '..', '..', 'bin', 'bash.exe'),
      );
    for (const base of [
      env.ProgramFiles,
      env['ProgramFiles(x86)'],
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'),
    ]) {
      if (base) candidates.push(join(base, 'Git', 'bin', 'bash.exe'));
    }
    found = candidates.find((c) => existsSync(c)) ?? null;
  } else {
    found =
      ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash'].find((c) =>
        existsSync(c),
      ) ?? onPath('bash');
  }
  if (env === process.env && platform === process.platform) cachedBash = found;
  return found;
}

/** Turn an interpolated value into Bash source: one quoted word, or several for arrays. */
export function toShellWords(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => toShellWords(v)).join(' ');
  if (value === null || value === undefined) {
    throw new TypeError('sh: cannot interpolate null or undefined');
  }
  if (
    typeof value === 'object' &&
    'stdout' in value &&
    typeof (value as ShResult).stdout === 'string'
  ) {
    return quoteArg((value as ShResult).stdout.trim());
  }
  return quoteArg(String(value));
}

/** Build a command string from a tagged template: literal parts verbatim, values quoted. */
export function buildCommand(
  strings: TemplateStringsArray | readonly string[],
  values: unknown[],
): string {
  let cmd = strings[0] ?? '';
  values.forEach((v, i) => {
    cmd += toShellWords(v) + (strings[i + 1] ?? '');
  });
  return cmd;
}

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  input?: string;
}

/** Run a Bash command and collect its output. Never rejects for a non-zero exit code. */
export function execBash(command: string, opts: ExecOptions): Promise<ShResult> {
  const bash = findBash();
  if (!bash) {
    return Promise.reject(
      new Error(
        process.platform === 'win32'
          ? 'Git Bash was not found. Install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH (see `rfx doctor`).'
          : 'bash was not found on PATH.',
      ),
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn(bash, ['-c', command], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) {
      timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs);
    }
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => err.push(b));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({
        command,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8') + (signal ? `\n[killed by ${signal}]` : ''),
        exitCode: code ?? (signal ? 137 : 1),
      });
    });
    child.stdin.end(opts.input ?? '');
  });
}

/** Synchronous variant for tiny probes (doctor, git helpers in tests). */
export function execBashSync(command: string, cwd: string): ShResult {
  const bash = findBash();
  if (!bash) throw new Error('bash not found');
  const r = spawnSync(bash, ['-c', command], { cwd, encoding: 'utf8', windowsHide: true });
  return { command, stdout: r.stdout ?? '', stderr: r.stderr ?? '', exitCode: r.status ?? 1 };
}
