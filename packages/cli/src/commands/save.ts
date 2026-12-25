import { realpathSync } from 'node:fs';
import { type CompileResult, compileEpisode, proposeNames } from '@reflex/compiler/compile';
import type { ScriptPlan } from '@reflex/compiler/plan';
import { synthesize } from '@reflex/compiler/synth';
import { compileCluster, refreshCaseParams } from '@reflex/compiler/unify';
import type { Episode } from '@reflex/core/ir';
import { findRepoRoot, toPosix } from '@reflex/core/paths';
import { claudeCli } from '@reflex/llm';
import type { Ctx } from '../env.ts';
import { explainRefusal, explainVerdict, printDetails, printNotSaved } from '../explain.ts';
import { c } from '../format.ts';
import {
  findScript,
  isUserEntry,
  isValidName,
  listScripts,
  type Scope,
  type ScriptEntry,
} from '../library.ts';
import { findOverlap, pickVerified, scriptEpisodeIds, verifyAndPromote } from '../promote.ts';

export interface SaveOptions {
  name?: string;
  global?: boolean;
  llm?: boolean;
  /** Merge this task into an existing script instead of creating a new one. */
  merge?: string;
  /** Save as a separate script even if it overlaps an existing one. */
  new?: boolean;
}

const SAVE_REQUEST = /(?:\/reflex:save|\brfx(?:\.mjs["']?)?\s+save\b)/;

function isSaveRequest(ep: Episode): boolean {
  return (
    ep.prompts.some((p) => SAVE_REQUEST.test(p)) ||
    ep.actions.some((a) => SAVE_REQUEST.test(String(a.args.command ?? '')))
  );
}

/** `abc123#2` (session prefix and episode index), a session prefix (its last task), or nothing (latest task here). */
export function pickEpisode(ctx: Ctx, selector: string | undefined): Episode | string {
  const store = ctx.store();
  if (selector) {
    const [sid, idx] = selector.split('#');
    const s = store.findSession(sid ?? '');
    if (!s) return `No session matches "${sid}". \`rfx sessions\` lists them.`;
    const eps = store.episodes(s.id).filter((e) => !isSaveRequest(e));
    const ep = idx === undefined ? eps.at(-1) : eps.find((e) => e.index === Number(idx));
    return (
      ep ?? `Session ${s.id} has no task #${idx}. \`rfx show ${s.id.slice(0, 8)}\` lists its tasks.`
    );
  }
  // Compare real paths (macOS temp and home folders are reached through symlinks such as
  // /var -> /private/var). Windows paths compare case-insensitively; elsewhere case matters.
  const norm = (p: string) => {
    let real = p;
    try {
      real = realpathSync.native(p);
    } catch {
      // the recorded folder may be gone; compare it as recorded
    }
    return process.platform === 'win32' ? toPosix(real).toLowerCase() : toPosix(real);
  };
  const root = norm(findRepoRoot(ctx.cwd));
  const ep = store
    .recentEpisodes(50)
    .find((e) => norm(e.repo.root) === root && !isSaveRequest(e) && e.actions.length > 0);
  return (
    ep ??
    'No recorded task in this repository yet. Do the task once in Claude Code with the reflex plugin enabled, then save it.'
  );
}

export function runHint(name: string, params: Record<string, unknown>): string {
  const args = Object.entries(params).map(
    ([k, v]) =>
      `--${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)} ${/\s/.test(String(v)) ? JSON.stringify(String(v)) : String(v)}`,
  );
  return `rfx run ${name}${args.length ? ` ${args.join(' ')}` : ''}`;
}

/** Print what a saved script takes and how to run it. */
export function printSaved(
  ctx: Ctx,
  verb: string,
  name: string,
  scope: Scope,
  summary: string,
  plan: ScriptPlan,
  params: Record<string, unknown>,
  file: string,
): void {
  ctx.out(`${c.green(verb)} ${c.bold(name)} (${scope}): ${summary}`);
  for (const b of plan.bindings.filter((x) => x.kind === 'param'))
    ctx.out(`  param ${c.bold(b.name)} ${c.dim(`(recorded: ${b.value})`)}`);
  for (const h of plan.bindings.filter((x) => x.kind === 'judgment'))
    ctx.out(`  AI hole ${c.bold(h.judgment!.purpose)}`);
  ctx.out(`Run it: ${runHint(name, params)}`);
  ctx.out(c.dim(file));
}

/** Recompile an existing script from its own runs plus new ones, verify, then replace it. */
export async function mergeInto(
  ctx: Ctx,
  target: ScriptEntry,
  fresh: Episode[],
  useLlm: boolean,
  /** The command that keeps the new runs in a script of their own. */
  separate: string,
): Promise<number> {
  if (!isUserEntry(target)) {
    ctx.err(
      `${target.name} is a built-in script. Save this as a new script (--new), or \`rfx eject ${target.name}\` first to merge into your own copy.`,
    );
    return 1;
  }
  const store = ctx.store();
  const own = scriptEpisodeIds(target)
    .map((id) => store.episode(id))
    .filter((e): e is Episode => e !== null);
  const all = [...own, ...fresh.filter((f) => !own.some((o) => o.id === f.id))];
  const merged = compileCluster(all, { name: target.name });
  const fix = `Keep it as a script of its own: ${separate}`;
  if (!merged.ok) {
    const why = { ...explainRefusal(merged), fix };
    if (ctx.json)
      ctx.out(JSON.stringify({ status: 'refused', reason: merged.reason, step: why.step, fix }));
    else printNotSaved(ctx, why, 'Not merged');
    return 2;
  }
  const chosen = await pickVerified(ctx, target.scope, merged);
  let source = chosen.source;
  if (useLlm) {
    try {
      await proposeNames(chosen.plan, claudeCli, { keepName: true });
      source = synthesize(chosen.plan);
      refreshCaseParams(chosen);
    } catch {
      // keep generated names
    }
  }
  if (!ctx.json)
    ctx.err(
      c.dim(
        `Merging ${chosen.episodes.length} runs into ${target.name}; verifying each in a sandbox...`,
      ),
    );
  const promoted = await verifyAndPromote(ctx, {
    name: target.name,
    scope: target.scope,
    source,
    cases: chosen.episodes,
    replace: target,
  });
  if (promoted.status !== 'verified') {
    const why = { ...explainVerdict(promoted.verdict), fix };
    if (ctx.json)
      ctx.out(
        JSON.stringify(
          { status: promoted.status, verdict: promoted.verdict, step: why.step, fix },
          null,
          2,
        ),
      );
    else {
      printNotSaved(ctx, why, 'Not merged');
      printDetails(ctx, promoted.verdict);
    }
    return 1;
  }
  const params = chosen.episodes[0]!.params;
  if (ctx.json) {
    ctx.out(
      JSON.stringify(
        {
          status: 'merged',
          name: target.name,
          verdict: promoted.verdict.summary,
          params,
          excluded: merged.excluded.map((e) => e.id),
        },
        null,
        2,
      ),
    );
  } else {
    printSaved(
      ctx,
      'Merged into',
      target.name,
      target.scope,
      promoted.verdict.summary,
      chosen.plan,
      params,
      promoted.file,
    );
    for (const n of merged.notes) ctx.out(c.dim(`  ${n}`));
  }
  return 0;
}

export async function saveCommand(
  ctx: Ctx,
  selector: string | undefined,
  opts: SaveOptions,
): Promise<number> {
  if (opts.name !== undefined && !isValidName(opts.name)) {
    ctx.err('Script names use lowercase letters, digits and dashes, like `release-patch`.');
    return 1;
  }
  const picked = pickEpisode(ctx, selector);
  if (typeof picked === 'string') {
    ctx.err(picked);
    return 1;
  }
  const ep = picked;
  const useLlm = opts.llm !== false && ctx.env.REFLEX_NO_LLM !== '1';

  if (opts.merge) {
    const target = findScript(opts.merge, ctx.cwd, ctx.env);
    if (!target) {
      ctx.err(`No script named "${opts.merge}".`);
      return 1;
    }
    return mergeInto(ctx, target, [ep], useLlm, `rfx save --new${selector ? ` ${selector}` : ''}`);
  }
  const owner = listScripts(ctx.cwd, ctx.env).find((x) => scriptEpisodeIds(x).includes(ep.id));
  if (owner && !opts.name) {
    ctx.err(
      `This task is already saved: the script "${owner.name}" already exists for it. Run it with: rfx run ${owner.name}`,
    );
    return 1;
  }
  // Consolidation: a near-duplicate of an existing script is a merge, not a second script.
  const overlap = opts.new || opts.name ? null : findOverlap(ctx, [ep]);
  if (overlap) {
    const sel = selector ? ` ${selector}` : '';
    if (ctx.json)
      ctx.out(
        JSON.stringify({ status: 'merge-proposed', script: overlap.script.name, episode: ep.id }),
      );
    else {
      ctx.out(`This task looks like the existing script "${overlap.script.name}".`);
      ctx.out(
        `  Merge it in (one script that handles both): rfx save --merge ${overlap.script.name}${sel}`,
      );
      ctx.out(`  Keep it separate: rfx save --new${sel}`);
    }
    return 3;
  }

  const compiled: CompileResult = await compileEpisode(ep, {
    ...(opts.name ? { name: opts.name } : {}),
    ...(useLlm ? { llm: claudeCli } : {}),
  });
  if (!compiled.ok) {
    const why = explainRefusal(compiled);
    if (ctx.json)
      ctx.out(
        JSON.stringify({
          status: 'refused',
          episode: ep.id,
          reason: compiled.reason,
          step: why.step,
          fix: why.fix,
        }),
      );
    else printNotSaved(ctx, why);
    return 2;
  }
  const name = compiled.plan.name;
  const scope: Scope = opts.global ? 'global' : 'project';
  if (findScript(name, ctx.cwd, ctx.env)) {
    ctx.err(
      `A script named "${name}" already exists. Save this one under another name: rfx save --new --name ${name}-2${selector ? ` ${selector}` : ''}`,
    );
    return 1;
  }
  if (!ctx.json)
    ctx.err(
      c.dim(`Compiled task "${ep.prompts[0] ?? ep.id}" into ${name}; verifying in a sandbox...`),
    );
  const promoted = await verifyAndPromote(ctx, {
    name,
    scope,
    source: compiled.source,
    cases: [
      {
        episode: ep,
        params: compiled.params,
        cassette: compiled.cassette,
        literalSource: compiled.literalSource,
      },
    ],
  });
  const verdict = promoted.verdict;
  if (promoted.status !== 'verified') {
    const why = explainVerdict(verdict);
    if (ctx.json)
      ctx.out(
        JSON.stringify(
          {
            status: verdict.status,
            episode: ep.id,
            draft: promoted.draft,
            verdict,
            step: why.step,
            fix: why.fix,
          },
          null,
          2,
        ),
      );
    else {
      printNotSaved(ctx, why);
      printDetails(ctx, verdict, promoted.draft);
    }
    return 1;
  }
  if (ctx.json) {
    ctx.out(
      JSON.stringify(
        {
          status: 'verified',
          name,
          scope,
          file: promoted.file,
          params: compiled.params,
          verdict: verdict.summary,
          notes: compiled.notes,
        },
        null,
        2,
      ),
    );
  } else {
    printSaved(
      ctx,
      'Saved',
      name,
      scope,
      verdict.summary,
      compiled.plan,
      compiled.params,
      promoted.file,
    );
  }
  return 0;
}
