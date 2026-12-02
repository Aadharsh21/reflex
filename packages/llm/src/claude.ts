import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
 * How to start the `claude` CLI without a shell. On Windows the native installer gives
 * `claude.exe`, but an npm install gives a `claude.cmd` shim, and starting a `.cmd` with
 * arguments needs `shell: true`, which Node 24 deprecates (DEP0190) because the arguments are
 * not escaped. So for the shim we run the JavaScript file it points at with Node directly.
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
    const exe = join(dir, 'claude.exe');
    if (existsSync(exe)) return { command: exe, args: [] };
    const shim = join(dir, 'claude.cmd');
    if (existsSync(shim)) {
      const fromShim = /"%(?:~dp0|dp0%)\\?([^"]+\.m?js)"/i.exec(readFileSync(shim, 'utf8'))?.[1];
      const candidates = [
        fromShim && join(dir, fromShim),
        join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'),
        join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.mjs'),
      ];
      const script = candidates.find((c): c is string => typeof c === 'string' && existsSync(c));
      if (script) return { command: process.execPath, args: [script] };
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
    const exe = found.find((f) => /\.exe$/i.test(f));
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
