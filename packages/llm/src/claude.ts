import { spawn } from 'node:child_process';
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

/** The real backend: spawns `claude` with the prompt on stdin. */
export const claudeCli: LlmBackend = (req) =>
  new Promise((resolve, reject) => {
    const child = spawn('claude', claudeArgs(req), {
      env: { ...process.env, [INTERNAL_ENV]: '1' },
      windowsHide: true,
      // The npm-installed CLI is a .cmd shim on Windows, which needs a shell to start.
      shell: process.platform === 'win32',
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
