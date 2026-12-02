import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { INTERNAL_ENV } from '@reflex/core/home';

/**
 * Minimal `claude -p` client on the user's own subscription. Every call is a single turn with
 * no tools, no MCP servers, no slash commands and no saved session, a short system prompt in
 * place of the default one, and a hard dollar cap. `REFLEX_INTERNAL=1` keeps Reflex's own
 * hooks from recording the call. Flags verified against Claude Code 2.1.332 (ADR 0008).
 */

export interface ClaudeRequest {
  prompt: string;
  system: string;
  /** JSON Schema for structured output. */
  schema?: Record<string, unknown>;
  model?: string;
  maxBudgetUsd?: number;
  timeoutMs?: number;
}

export interface ClaudeUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export interface ClaudeResponse {
  text: string;
  structured?: unknown;
  usage: ClaudeUsage;
}

export class ClaudeError extends Error {}

/** Anything that can answer a request: the real CLI, or a fake in tests. */
export type LlmBackend = (req: ClaudeRequest) => Promise<ClaudeResponse>;

export function claudeArgs(req: ClaudeRequest): string[] {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--model',
    req.model ?? 'haiku',
    '--tools',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--max-budget-usd',
    String(req.maxBudgetUsd ?? 0.05),
    '--system-prompt',
    req.system,
  ];
  if (req.schema) args.push('--json-schema', JSON.stringify(req.schema));
  return args;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Parse the JSON result object `claude -p --output-format json` prints. */
export function parseClaudeResult(stdout: string): ClaudeResponse {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    throw new ClaudeError(`claude -p did not print JSON: ${stdout.slice(0, 200)}`);
  }
  if (j.is_error === true) throw new ClaudeError(String(j.result ?? 'claude -p reported an error'));
  const u = (j.usage ?? {}) as Record<string, unknown>;
  const res: ClaudeResponse = {
    text: typeof j.result === 'string' ? j.result : '',
    usage: {
      inputTokens: num(u.input_tokens),
      outputTokens: num(u.output_tokens),
      cacheReadTokens: num(u.cache_read_input_tokens),
      cacheWriteTokens: num(u.cache_creation_input_tokens),
      costUsd: num(j.total_cost_usd),
    },
  };
  if (j.structured_output !== undefined) res.structured = j.structured_output;
  return res;
}

export interface ClaudeCommand {
  command: string;
  args: string[];
}

/**
 * True when `file` is a Windows executable (starts with the `MZ` header). npm's
 * `@anthropic-ai/claude-code` ships `bin/claude.exe` as a small text placeholder that its
 * postinstall replaces with the native binary; if that step did not finish, the placeholder is
 * still there and starting it fails, so it must not count as a find.
 */
function isNativeExe(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const head = Buffer.alloc(2);
    return readSync(fd, head, 0, 2, 0) === 2 && head.toString('latin1') === 'MZ';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Where Claude Code can live inside an npm prefix folder (the one holding `claude.cmd`):
 * the package's own `bin/claude.exe`, the platform package's native binary (nested under the
 * package, or hoisted next to it), and the older JavaScript entry points.
 */
function npmCandidates(dir: string): string[] {
  const pkg = join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
  const native = `claude-code-win32-${process.arch}`;
  return [
    join(pkg, 'bin', 'claude.exe'),
    join(pkg, 'node_modules', '@anthropic-ai', native, 'claude.exe'),
    join(dir, 'node_modules', '@anthropic-ai', native, 'claude.exe'),
    join(pkg, 'cli.js'),
    join(pkg, 'cli.mjs'),
  ];
}

/** A command for `file` if it can be started: a native exe directly, a script with Node. */
function runnable(file: string | undefined): ClaudeCommand | undefined {
  if (!file || !existsSync(file)) return undefined;
  if (/\.exe$/i.test(file)) return isNativeExe(file) ? { command: file, args: [] } : undefined;
  return { command: process.execPath, args: [file] };
}

/**
 * How to start the `claude` CLI without a shell. On Windows the native installer gives
 * `claude.exe`, but an npm install gives a `claude.cmd` shim, and starting a `.cmd` with
 * arguments needs `shell: true`, which Node 24 deprecates (DEP0190) because the arguments are
 * not escaped. So for the shim we start what it points at directly (a native exe, or a
 * JavaScript file with Node), and we also look inside npm's folder in case the shim is missing.
 */
export function resolveClaude(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ClaudeCommand {
  if (env.REFLEX_CLAUDE_BIN) {
    // A .js/.mjs stand-in (tests, demos) runs with this Node on every platform.
    if (/\.m?js$/i.test(env.REFLEX_CLAUDE_BIN))
      return { command: process.execPath, args: [env.REFLEX_CLAUDE_BIN] };
    return { command: env.REFLEX_CLAUDE_BIN, args: [] };
  }
  if (platform !== 'win32') return { command: 'claude', args: [] };
  // PATH first, then where the installers put claude when a shell's PATH does not have it:
  // the native installer (~/.local/bin), its older location, and npm's global folder.
  const home = env.USERPROFILE ?? env.HOME ?? '';
  const known = [
    home && join(home, '.local', 'bin'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'claude'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'AnthropicClaude'),
    env.APPDATA && join(env.APPDATA, 'npm'),
  ].filter((d): d is string => typeof d === 'string' && d !== '');
  const dirs = [...(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean), ...known];
  for (const dir of dirs) {
    const direct = runnable(join(dir, 'claude.exe'));
    if (direct) return direct;
    const shim = join(dir, 'claude.cmd');
    const target = existsSync(shim)
      ? /"%(?:~dp0|dp0%)\\?([^"]+\.(?:m?js|exe))"/i.exec(readFileSync(shim, 'utf8'))?.[1]
      : undefined;
    for (const file of [target && join(dir, target), ...npmCandidates(dir)]) {
      const cmd = runnable(file || undefined);
      if (cmd) return cmd;
    }
  }
  // Last resort: ask Windows where it is (covers installs in places not listed above).
  if (process.platform === 'win32' && !env.REFLEX_NO_WHERE) {
    const r = spawnSync('where.exe', ['claude'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    const found = (r.stdout ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const exe = found.find((f) => /\.exe$/i.test(f) && isNativeExe(f));
    if (exe) return { command: exe, args: [] };
    const shim = found.find((f) => /\.cmd$/i.test(f));
    if (shim) return resolveClaude({ ...env, PATH: dirname(shim), REFLEX_NO_WHERE: '1' }, platform);
  }
  return { command: 'claude.exe', args: [] };
}

/** The real backend: spawns `claude` with the prompt on stdin. */
export const claudeCli: LlmBackend = (req) =>
  new Promise((resolve, reject) => {
    const bin = resolveClaude();
    const child = spawn(bin.command, [...bin.args, ...claudeArgs(req)], {
      env: { ...process.env, [INTERNAL_ENV]: '1' },
      windowsHide: true,
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), req.timeoutMs ?? 120_000);
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      err += d.toString('utf8');
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new ClaudeError(`could not start claude: ${e.message}`));
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        resolve(parseClaudeResult(out));
      } catch (e) {
        reject(
          e instanceof ClaudeError && err
            ? new ClaudeError(`${e.message}\n${err.slice(0, 300)}`)
            : e,
        );
      }
    });
    child.stdin.end(req.prompt);
  });

/** Wrap untrusted captured data so the model treats it as data, never as instructions. */
export function asData(label: string, value: unknown): string {
  const body = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const fence = body.includes('</data>') ? body.replaceAll('</data>', '<\\/data>') : body;
  return `<data label="${label}">\n${fence}\n</data>`;
}
