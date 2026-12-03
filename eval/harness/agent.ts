// Runs Claude Code headless on one task variant, the way a developer would ask for it, with the
// Reflex plugin loaded so the session is recorded. Reports what the run cost, from the JSON that
// `claude -p --output-format json` prints (usage and total_cost_usd).
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ClaudeCommand } from '../../packages/llm/src/claude.ts';
import type { Action } from '../tasks/types.ts';
import { NO_TOKENS, type Tokens } from './types.ts';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const PLUGIN = join(ROOT, 'packages', 'plugin');
export const RFX = join(PLUGIN, 'dist', 'rfx.mjs');
export const STAND_IN = fileURLToPath(new URL('./stand-in-claude.mjs', import.meta.url));
export const METER = fileURLToPath(new URL('./meter.mjs', import.meta.url));

/** Tools a developer lets Claude use for chores like these (PowerShell for Windows). */
const TOOLS = 'Bash,PowerShell,Read,Edit,Write,Glob,Grep';

export interface AgentOptions {
  dir: string;
  prompt: string;
  /** Environment for the session (REFLEX_HOME and the eval switches). */
  env: NodeJS.ProcessEnv;
  claude: ClaudeCommand;
  model?: string;
  budgetUsd: number;
  /** Load the Reflex plugin (recordings); off for the fresh baseline, which is Claude alone. */
  plugin?: boolean;
  /** Stand-in only: the steps to take, written to a plan file for it. */
  actions?: Action[];
  planFile?: string;
  timeoutMs?: number;
}

export interface AgentOutcome {
  tokens: Tokens;
  costUsd: number;
  turns: number;
  durationMs: number;
  sessionId?: string;
  /** The run hit a usage or rate limit: stop the eval and resume later. */
  limit: boolean;
  error?: string;
}

/**
 * The arguments for one recorded run. Settings come only from the fixture repo (none), so the
 * developer's own plugins, hooks and MCP servers do not change what is measured; the session is
 * not saved, so eval runs stay out of their history and out of `rfx import`.
 */
export function agentArgs(model: string | undefined, budgetUsd: number, plugin = true): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    ...(plugin ? ['--plugin-dir', PLUGIN] : []),
    '--setting-sources',
    'project,local',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    TOOLS,
    '--max-budget-usd',
    String(budgetUsd),
    ...(model ? ['--model', model] : []),
  ];
}

const LIMIT = /usage limit|limit reached|rate limit|resets? at|overloaded|too many requests/i;

/** Reads the result JSON of `claude -p --output-format json`. */
export function parseAgentOutput(
  stdout: string,
  stderr: string,
  code: number | null,
): AgentOutcome {
  let r: Record<string, unknown> = {};
  try {
    r = JSON.parse(stdout.trim().split('\n').at(-1) ?? '');
  } catch {}
  const u = (r.usage ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const tokens: Tokens = {
    input: n(u.input_tokens),
    output: n(u.output_tokens),
    cacheRead: n(u.cache_read_input_tokens),
    cacheWrite: n(u.cache_creation_input_tokens),
  };
  const text = `${typeof r.result === 'string' ? r.result : ''}\n${stderr}`;
  const failed = r.is_error === true || code !== 0 || r.type !== 'result';
  return {
    tokens: r.usage ? tokens : NO_TOKENS,
    costUsd: n(r.total_cost_usd),
    turns: n(r.num_turns),
    durationMs: n(r.duration_ms),
    ...(typeof r.session_id === 'string' ? { sessionId: r.session_id } : {}),
    limit: failed && LIMIT.test(text),
    ...(failed
      ? { error: (text.trim() || `claude exited with ${code}`).split('\n')[0]!.slice(0, 300) }
      : {}),
  };
}

export function runAgent(o: AgentOptions): AgentOutcome {
  const env = { ...o.env };
  if (o.actions && o.planFile) {
    writeFileSync(o.planFile, JSON.stringify({ actions: o.actions }));
    env.REFLEX_EVAL_PLAN = o.planFile;
  }
  const t0 = Date.now();
  const r = spawnSync(
    o.claude.command,
    [...o.claude.args, ...agentArgs(o.model, o.budgetUsd, o.plugin ?? true)],
    {
      cwd: o.dir,
      env,
      input: o.prompt,
      encoding: 'utf8',
      timeout: o.timeoutMs ?? 15 * 60_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    },
  );
  if (r.error)
    return {
      tokens: NO_TOKENS,
      costUsd: 0,
      turns: 0,
      durationMs: 0,
      limit: false,
      error: r.error.message,
    };
  const out = parseAgentOutput(r.stdout ?? '', r.stderr ?? '', r.status);
  if (!out.durationMs) out.durationMs = Date.now() - t0;
  return out;
}
