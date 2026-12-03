// What the eval records. eval/results/latest.json holds one `Results`; the report is made
// from it alone, so `pnpm eval:report` can rebuild docs/benchmarks.md at any time.

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Everything sent to and read from the model; the unit the report compares. */
export const totalTokens = (t: Tokens): number => t.input + t.output + t.cacheRead + t.cacheWrite;
export const NO_TOKENS: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export const addTokens = (a: Tokens, b: Tokens): Tokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});

/** One Claude Code session (`claude -p`) doing the task from scratch. */
export interface AgentRun {
  params: Record<string, string>;
  tokens: Tokens;
  costUsd: number;
  turns: number;
  durationMs: number;
  /** The task's own check passed afterwards. */
  ok: boolean;
  reason?: string;
  error?: string;
}

/** Model calls Reflex itself made in a phase, read from the meter. */
export interface Metered {
  calls: number;
  tokens: Tokens;
  costUsd: number;
}

export interface CompileResult extends Metered {
  /** accept: a repeat suggestion from both runs; save: the last run alone; none: refused. */
  path: 'accept' | 'save' | 'none';
  script?: string;
  /** "2/2": recorded runs the verifier replayed and matched. */
  verified?: string;
  note: string;
}

export interface HeldOutResult extends Metered {
  params: Record<string, string>;
  /** The script the router picked, or null when it ran nothing. */
  routed: string | null;
  /** A one-word yes was needed: the router offered the script, or a step waited to be allowed. */
  confirmed: boolean;
  exitCode: number | null;
  durationMs: number;
  ok: boolean;
  reason?: string;
}

export interface TaskResult {
  name: string;
  summary: string;
  kind: 'mechanical' | 'judgment';
  recordings: AgentRun[];
  compile?: CompileResult;
  heldOut?: HeldOutResult;
  /** Only with --fresh-baseline: Claude doing the held-out variant from scratch. */
  fresh?: AgentRun;
  done: boolean;
}

export interface Results {
  version: 1;
  mode: 'live' | 'stand-in';
  startedAt: string;
  updatedAt: string;
  complete: boolean;
  platform: string;
  node: string;
  claudeVersion: string;
  model: string;
  baseline: 'median-of-recordings' | 'fresh';
  tasks: TaskResult[];
  /** Offline measurements kept alongside (hook latency, healing), when they were run. */
  extras?: {
    hooks?: {
      capturedP95Ms: number;
      routingP95Ms: number;
      budgetMs: number;
      routeBudgetMs: number;
    };
    healing?: { healed: number; cases: number; date: string; platform: string };
  };
}
