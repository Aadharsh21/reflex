import { z } from 'zod';

/** Intermediate representation of captured work. See ARCHITECTURE.md section 6. */

export const EffectClassSchema = z.enum(['pure', 'read', 'local-write', 'unknown', 'external']);

export const ActionKindSchema = z.enum([
  'shell',
  'read',
  'write',
  'edit',
  'search',
  'mcp',
  'web',
  'other',
]);
export type ActionKind = z.infer<typeof ActionKindSchema>;

/** Why an action is left out of a compiled script. */
export const PruneReasonSchema = z.enum(['exploration', 'retried', 'failed', 'ignored']);
export type PruneReason = z.infer<typeof PruneReasonSchema>;

export const ResultSummarySchema = z.object({
  status: z.enum(['ok', 'error']),
  exitCode: z.number().int().optional(),
  /** Output text as captured (possibly head and tail of a truncated body). */
  output: z.string().default(''),
  error: z.string().optional(),
  /** SHA-256 of the full output, when known. */
  digest: z.string().optional(),
  truncated: z.boolean().default(false),
  changedFiles: z.array(z.string()).default([]),
});
export type ResultSummary = z.infer<typeof ResultSummarySchema>;

/** One structured edit: replace `old` with `new` (all occurrences when `replaceAll`). */
export const EditHunkSchema = z.object({
  old: z.string(),
  new: z.string(),
  replaceAll: z.boolean().default(false),
});
export type EditHunk = z.infer<typeof EditHunkSchema>;

export const ActionSchema = z.object({
  id: z.string(),
  /** Position within the episode, from 0. */
  seq: z.number().int(),
  kind: ActionKindSchema,
  /** Original Claude Code tool name (Bash, Read, Edit, mcp__x__y, ...). */
  tool: z.string(),
  toolUseId: z.string().optional(),
  /** Normalized arguments: repo-relative POSIX paths, parsed shell commands, edit hunks. */
  args: z.record(z.string(), z.unknown()),
  result: ResultSummarySchema,
  effect: EffectClassSchema,
  durationMs: z.number().optional(),
  failed: z.boolean(),
  pruned: PruneReasonSchema.nullable().default(null),
  ts: z.number(),
});
export type Action = z.infer<typeof ActionSchema>;

export const TokenUsageSchema = z.object({
  inputTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  cacheReadTokens: z.number().default(0),
  cacheWriteTokens: z.number().default(0),
  costUsd: z.number().optional(),
  estimated: z.boolean().default(true),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const RepoFingerprintSchema = z.object({
  root: z.string(),
  head: z.string().nullable(),
  /** Marker files present at the root, e.g. package.json, Cargo.toml. */
  markers: z.array(z.string()).default([]),
});
export type RepoFingerprint = z.infer<typeof RepoFingerprintSchema>;

export const EpisodeSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  /** Index of the episode within its session, from 0. */
  index: z.number().int(),
  repo: RepoFingerprintSchema,
  /** The prompt(s) that started and refined the task, in order. */
  prompts: z.array(z.string()),
  intent: z.string(),
  actions: z.array(ActionSchema),
  finalMessage: z.string().optional(),
  outcome: z.enum(['success', 'partial', 'failed', 'unknown']),
  baseline: TokenUsageSchema,
  startedAt: z.number(),
  endedAt: z.number(),
});
export type Episode = z.infer<typeof EpisodeSchema>;
