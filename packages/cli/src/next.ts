import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homePaths } from '@reflex/core/home';
import type { RunRow } from '@reflex/store';
import type { Ctx } from './env.ts';
import { c } from './format.ts';

/**
 * Next-step suggestions (F8.3): "you usually run B after A", learned from run history. Only
 * finished live runs count; B must start within 30 minutes of A ending and before A runs
 * again. Offered after a successful run when B followed at least 3 of A's recent runs and at
 * least half of them. `rfx dismiss-next A B` stops it for good.
 */

export interface NextStep {
  script: string;
  count: number;
  of: number;
}

export const NEXT_DEFAULTS = { windowMs: 30 * 60_000, min: 3, ratio: 0.5, history: 20 };

export function nextStep(
  runs: RunRow[],
  after: { script: string; excludeRun?: string },
  dismissed: ReadonlySet<string> = new Set(),
  o = NEXT_DEFAULTS,
): NextStep | null {
  const live = runs
    .filter((r) => r.mode === 'live' && r.id !== after.excludeRun)
    .sort((a, b) => a.startedAt - b.startedAt);
  const mine = live.filter((r) => r.script === after.script && r.status === 'ok').slice(-o.history);
  if (mine.length === 0) return null;
  const counts = new Map<string, number>();
  for (const a of mine) {
    const end = a.endedAt ?? a.startedAt;
    const nextSame = live.find((r) => r.script === after.script && r.startedAt > a.startedAt);
    const follower = live.find(
      (r) =>
        r.startedAt >= end &&
        r.startedAt - end <= o.windowMs &&
        r.script !== after.script &&
        (!nextSame || r.startedAt < nextSame.startedAt),
    );
    if (follower) counts.set(follower.script, (counts.get(follower.script) ?? 0) + 1);
  }
  const [best] = [...counts.entries()]
    .filter(([b]) => !dismissed.has(`${after.script}>${b}`))
    .sort((x, y) => y[1] - x[1]);
  if (!best || best[1] < o.min || best[1] / mine.length < o.ratio) return null;
  return { script: best[0], count: best[1], of: mine.length };
}

const dismissedFile = (env: NodeJS.ProcessEnv) => join(homePaths(env).root, 'next-dismissed.json');

export function readDismissed(env: NodeJS.ProcessEnv): Set<string> {
  try {
    return new Set(JSON.parse(readFileSync(dismissedFile(env), 'utf8')) as string[]);
  } catch {
    return new Set();
  }
}

/** The one line shown after a run, or null. */
export function nextLine(ctx: Ctx, script: string, runId: string): string | null {
  const n = nextStep(
    ctx.store().listRuns(2000),
    { script, excludeRun: runId },
    readDismissed(ctx.env),
  );
  if (!n) return null;
  return `You usually run ${n.script} next (${n.count} of the last ${n.of} times): rfx run ${n.script}   (rfx dismiss-next ${script} ${n.script} to stop)`;
}

export function dismissNextCommand(ctx: Ctx, a: string, b: string): number {
  const all = readDismissed(ctx.env);
  all.add(`${a}>${b}`);
  mkdirSync(homePaths(ctx.env).root, { recursive: true });
  writeFileSync(dismissedFile(ctx.env), JSON.stringify([...all], null, 2));
  ctx.out(`Reflex will not suggest ${b} after ${a} again.`);
  return 0;
}

export function printNext(ctx: Ctx, script: string, runId: string): void {
  const line = nextLine(ctx, script, runId);
  if (line) ctx.err(c.dim(line));
}
