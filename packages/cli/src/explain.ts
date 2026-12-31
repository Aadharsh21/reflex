import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { compileEpisode } from '@reflex/compiler/compile';
import type { Refusal, RefusalCause } from '@reflex/compiler/plan';
import type { Episode } from '@reflex/core/ir';
import { findRepoRoot } from '@reflex/core/paths';
import type { Verdict } from '@reflex/verifier';
import type { Ctx } from './env.ts';
import { c, clip } from './format.ts';
import { verifyAndPromote } from './promote.ts';

/** Why a task was not saved: what happened, the step that blocked it, and what to try. */
export interface Explanation {
  why: string;
  step?: string;
  fix: string;
}

const FIXES: Record<RefusalCause, string> = {
  mcp: 'Ask Claude for the task again and tell it to use a command-line tool for that step instead (for GitHub, `gh`). Then type `rfx save`.',
  web: 'Ask Claude for the task again and tell it to use `curl` for that step. Then type `rfx save`.',
  tool: 'Ask Claude for the task again and tell it to do that step with a shell command. Then type `rfx save`.',
  judgment:
    'Leave this one to Claude. If part of it is the same every time, ask Claude for only that part, then type `rfx save`.',
  'nothing-to-replay':
    'Save a task in which Claude ran commands or changed files. `rfx sessions` and `rfx show <session>` list what was recorded.',
  'different-steps':
    'Ask Claude for the task once more, naming the steps you want. Then type `rfx suggest`.',
  'one-run': 'Ask Claude for the task once more. Then type `rfx suggest`.',
};

export function explainRefusal(r: Refusal): Explanation {
  return { why: r.reason, ...(r.step ? { step: r.step } : {}), fix: FIXES[r.cause] };
}

const firstLine = (s: string) => clip(s.split('\n')[0] ?? s, 160);
/** Traces mark shell steps `sh` or `ps`; the user knows them as commands. */
const plain = (s: string) => firstLine(s.replace(/^(?:sh|ps) /, ''));

/** What a mismatch from the verifier means, in words a user can act on. */
function describeMismatch(m: string): string {
  const differs = /^step \d+ differs: expected (.*), got (.*)$/s.exec(m);
  if (differs)
    return `Claude did \`${plain(differs[1]!)}\`, the script did \`${plain(differs[2]!)}\``;
  const step = /^(missing|extra) step: (.*)$/s.exec(m);
  if (step)
    return step[1] === 'missing'
      ? `the script left out \`${plain(step[2]!)}\``
      : `the script also did \`${plain(step[2]!)}\``;
  const file = /^file (.*) (differs|missing|unexpected)$/s.exec(m);
  if (file)
    return {
      differs: `${file[1]} came out different`,
      missing: `${file[1]} was not created`,
      unexpected: `${file[1]} should not be there`,
    }[file[2] as 'differs' | 'missing' | 'unexpected'];
  return firstLine(m.replace(/^script (?:failed|aborted|held): /, ''));
}

export function explainVerdict(v: Verdict): Explanation {
  // `verifyAll` puts the run's number in front of each mismatch.
  const all = v.mismatches.map((m) => {
    const p = /^run (\d+): (.*)$/s.exec(m);
    return { run: p ? Number(p[1]) : 1, text: p ? p[2]! : m };
  });
  // A real difference says more than a run that could not be checked.
  const unchecked = (t: string) =>
    /^the recorded steps do not replay|^the run cannot be reproduced/.test(t);
  const first = all.find((m) => !unchecked(m.text)) ?? all[0] ?? { run: 1, text: v.summary };
  const where = v.episodes > 1 ? `run ${first.run}, ` : '';

  const start = /^the recorded steps do not replay from the start commit: (.*)$/s.exec(first.text);
  if (start) {
    const outside = /^"(.*)" names (.*), outside the sandbox; it was not run\.$/s.exec(start[1]!);
    if (outside)
      return {
        why: 'Claude used a folder outside this repo, so Reflex could not check the script.',
        step: `${where}${firstLine(outside[1]!)} (names ${outside[2]})`,
        fix: 'Ask Claude for the task again and tell it to use only files in this repo. Then type `rfx save`.',
      };
    return {
      why: 'Reflex could not repeat the recorded steps, so it could not check the script.',
      step: `${where}${firstLine(start[1]!)}`,
      fix: 'Reflex repeats the steps on the last commit before the task. If a step needs a file that was not committed then, commit it first. Ask Claude for the task again, then type `rfx save`.',
    };
  }
  const opaque = /^the run cannot be reproduced in the sandbox: `(.*)` was replayed/s.exec(
    first.text,
  );
  if (opaque)
    return {
      why: 'Reflex could not tell what one of the steps does, so it could not check the script.',
      step: `${where}${firstLine(opaque[1]!)}`,
      fix: 'Ask Claude for the task again and tell it to use plain commands for that step, one at a time. Then type `rfx save`.',
    };
  const bad = new Set(all.map((m) => m.run)).size;
  return {
    why:
      v.episodes > 1
        ? `In a test, the script did not do what Claude did in ${bad} of ${v.episodes} runs.`
        : 'In a test, the script did not do what Claude did.',
    step: `${where}${describeMismatch(first.text)}`,
    fix: 'Ask Claude for the task once more and put every value that changes (a version, a name) in your request. Then type `rfx suggest`.',
  };
}

/**
 * When runs do not fit one script, one of them often works alone. Try the latest ones in the
 * sandbox, so the command offered as a fix is known to work.
 */
export async function savableRun(
  ctx: Ctx,
  episodes: Episode[],
  startedIn = ctx.cwd,
): Promise<string | null> {
  for (const ep of [...episodes].sort((a, b) => b.startedAt - a.startedAt).slice(0, 3)) {
    try {
      const one = await compileEpisode(ep);
      if (!one.ok) continue;
      const check = await verifyAndPromote(ctx, {
        name: `${one.plan.name}-one-run`,
        scope: 'project',
        source: one.source,
        cases: [
          {
            episode: ep,
            params: one.params,
            cassette: one.cassette,
            literalSource: one.literalSource,
          },
        ],
        dryRun: true,
      });
      if (check.status !== 'verified')
        rmSync(dirname(check.draft), { recursive: true, force: true });
      if (check.status !== 'checked') continue;
      const root = findRepoRoot(ctx.cwd);
      const elsewhere = findRepoRoot(startedIn) === root ? '' : ` in ${root}`;
      const ask = clip(ep.prompts[0] ?? ep.intent, 60);
      return `One of the runs works as a script by itself ("${ask}"). Save it${elsewhere}: rfx save --new ${ep.sessionId}#${ep.index}`;
    } catch {
      // Only a hint: the reason already found still stands.
    }
  }
  return null;
}

export function printNotSaved(ctx: Ctx, e: Explanation, verb = 'Not saved'): void {
  ctx.out(`${verb}: ${e.why}`);
  if (e.step) ctx.out(`  ${c.bold('Blocked by:')} ${e.step}`);
  ctx.out(`  ${c.bold('Try:')} ${e.fix}`);
}

/** The verifier's own words, for whoever wants to look closer. */
export function printDetails(ctx: Ctx, v: Verdict, draft?: string): void {
  ctx.out(c.dim(`  Details: ${v.summary}`));
  for (const m of v.mismatches) ctx.out(c.dim(`  - ${m}`));
  if (draft) ctx.out(c.dim(`  Draft kept at ${draft}`));
}
