import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { quoteArg } from '@reflex/core/bash';
import { quotePs } from '@reflex/core/powershell';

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

/**
 * How to start Bash so that it reads the command exactly as it is written here. Windows hands a
 * program one line of text, which each program splits itself: Node writes `\\` for programs that
 * keep it, but Git Bash reads it as one `\`. That changed values, and undid the escapes that keep
 * them from running as code. So for Git Bash, every backslash and double quote gets a backslash.
 */
export function bashArgs(
  bash: string,
  command: string,
  platform = process.platform,
): { args: string[]; options: { argv0?: string; windowsVerbatimArguments?: true } } {
  if (platform !== 'win32') return { args: ['-c', command], options: {} };
  return {
    args: ['-c', `"${command.replace(/[\\"]/g, '\\$&')}"`],
    options: { argv0: `"${bash}"`, windowsVerbatimArguments: true },
  };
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
    const { args, options } = bashArgs(bash, command);
    const child = spawn(bash, args, {
      ...options,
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
    // A command that exits without reading stdin closes the pipe; that is not an error.
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}

/** Synchronous variant for tiny probes (doctor, git helpers in tests). */
export function execBashSync(command: string, cwd: string): ShResult {
  const bash = findBash();
  if (!bash) throw new Error('bash not found');
  const { args, options } = bashArgs(bash, command);
  const r = spawnSync(bash, args, { ...options, cwd, encoding: 'utf8', windowsHide: true });
  return { command, stdout: r.stdout ?? '', stderr: r.stderr ?? '', exitCode: r.status ?? 1 };
}

let cachedPs: string | null | undefined;

/**
 * Locate PowerShell: PowerShell 7 (`pwsh`) when installed, otherwise Windows PowerShell 5.1,
 * the same preference Claude Code's PowerShell tool has. Override with REFLEX_POWERSHELL.
 */
export function findPowerShell(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): string | null {
  if (cachedPs !== undefined && env === process.env && platform === process.platform)
    return cachedPs;
  let found: string | null = null;
  if (env.REFLEX_POWERSHELL && existsSync(env.REFLEX_POWERSHELL)) found = env.REFLEX_POWERSHELL;
  else if (platform === 'win32') {
    found =
      onPath('pwsh.exe') ??
      [
        env.ProgramFiles && join(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'),
        join(
          env.SystemRoot ?? 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        ),
      ].find((c): c is string => typeof c === 'string' && existsSync(c)) ??
      null;
  } else {
    found =
      onPath('pwsh') ??
      ['/usr/local/bin/pwsh', '/opt/microsoft/powershell/7/pwsh', '/usr/bin/pwsh'].find((c) =>
        existsSync(c),
      ) ??
      null;
  }
  if (env === process.env && platform === process.platform) cachedPs = found;
  return found;
}

/** Turn an interpolated value into PowerShell source: one quoted argument, or several for arrays. */
export function toPowerShellWords(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => toPowerShellWords(v)).join(' ');
  if (value === null || value === undefined)
    throw new TypeError('ps: cannot interpolate null or undefined');
  if (
    typeof value === 'object' &&
    'stdout' in value &&
    typeof (value as ShResult).stdout === 'string'
  ) {
    return quotePs((value as ShResult).stdout.trim());
  }
  return quotePs(String(value));
}

export function buildPowerShell(
  strings: TemplateStringsArray | readonly string[],
  values: unknown[],
): string {
  let cmd = strings[0] ?? '';
  values.forEach((v, i) => {
    cmd += toPowerShellWords(v) + (strings[i + 1] ?? '');
  });
  return cmd;
}

/**
 * Run a PowerShell command. It is passed base64-encoded (no quoting surprises), output is
 * UTF-8, and the exit code is the last native program's code, or 1 after a terminating error.
 */
export function execPowerShell(command: string, opts: ExecOptions): Promise<ShResult> {
  const ps = findPowerShell();
  if (!ps) {
    return Promise.reject(
      new Error(
        'PowerShell was not found. On macOS or Linux install PowerShell 7 (pwsh) to run scripts recorded on Windows.',
      ),
    );
  }
  const wrapped = [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$global:LASTEXITCODE = 0',
    command,
    // Always explicit, as Claude Code records it: without it, PowerShell exits with 1 when the
    // last cmdlet reported an error the command had silenced.
    'exit $LASTEXITCODE',
  ].join('\n');
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = spawn(
      ps,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs);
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
    // A command that exits without reading stdin closes the pipe; that is not an error.
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}
