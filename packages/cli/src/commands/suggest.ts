import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  markShown,
  pendingSuggestion,
  type SuggestionFile,
  suggestionLine,
  suggestionPaths,
} from '@reflex/capture/notify';
import { findRepeats } from '@reflex/compiler/cluster';
import { proposeNames } from '@reflex/compiler/compile';
import { synthesize } from '@reflex/compiler/synth';
import { compileCluster, refreshCaseParams } from '@reflex/compiler/unify';
import { shortHash } from '@reflex/core/hash';
import { homePaths } from '@reflex/core/home';
import type { Episode } from '@reflex/core/ir';
import { findRepoRoot } from '@reflex/core/paths';
import { claudeCli } from '@reflex/llm';
import type { SuggestionRow } from '@reflex/store';
import type { Ctx } from '../env.ts';
import {
  explainRefusal,
  explainVerdict,
  printDetails,
  printNotSaved,
  savableRun,
} from '../explain.ts';
import { c, clip, table } from '../format.ts';
import { findScript, isValidName, type Scope } from '../library.ts';
import { coveredBy, findOverlap, pickVerified, verifyAndPromote } from '../promote.ts';
import { mergeInto, printSaved } from './save.ts';

/**
 * Detect repeats across recorded episodes and keep the suggestion list (in SQLite, mirrored to
 * `suggestions.json` for the Stop hook). Episodes already covered by a script are skipped, and
 * a dismissed suggestion never comes back.
 */
export function refreshSuggestions(ctx: Ctx): SuggestionRow[] {
  const store = ctx.store();
  const { shown, file } = suggestionPaths(ctx.env);
  if (existsSync(shown)) {
    for (const id of readFileSync(shown, 'utf8').split(/\r?\n/).filter(Boolean)) {
      const s = store.findSuggestion(id);
      if (s && s.status === 'new') store.setSuggestionStatus(s.id, 'shown');
    }
  }
  for (const cluster of findRepeats(store.recentEpisodes(1000))) {
    const roots = new Set(cluster.episodes.map((e) => e.repo.root));
    // Look at the scripts of the repo the runs happened in, not of wherever rfx was started.
    const here = roots.size === 1 && existsSync([...roots][0]!) ? [...roots][0]! : ctx.cwd;
    if (coveredBy(ctx, here, cluster.episodes)) continue;
    store.upsertSuggestion({
      id: `s${shortHash(cluster.id, 6)}`,
      cluster: cluster.id,
      episodeIds: cluster.episodes.map((e) => e.id),
      intent: cluster.intent.split('\n')[0] ?? cluster.intent,
      root: roots.size === 1 ? [...roots][0]! : '*',
    });
  }
  const pending = store.suggestions(['new']);
  const out: SuggestionFile = {
    updatedAt: Date.now(),
    items: pending.map((s) => ({
      id: s.id,
      root: s.root,
      intent: s.intent,
      count: s.episodeIds.length,
    })),
  };
  mkdirSync(homePaths(ctx.env).root, { recursive: true });
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  return store.suggestions(['new', 'shown']);
}

export function suggestCommand(ctx: Ctx, opts: { refresh?: boolean; quiet?: boolean }): number {
  const list = refreshSuggestions(ctx);
  if (opts.quiet) return 0;
  if (ctx.json) {
    ctx.out(JSON.stringify(list, null, 2));
    return 0;
  }
  printSuggestions(ctx, list);
  return 0;
}

export function printSuggestions(ctx: Ctx, list: SuggestionRow[]): void {
  if (list.length === 0) {
    ctx.out(
      'No repeated tasks yet. When you do the same kind of task twice, Reflex offers to save it here.',
    );
    return;
  }
  ctx.out(
    table([
      [c.dim('ID'), c.dim('RUNS'), c.dim('TASK'), c.dim('REPO')],
      ...list.map((s) => [
        c.cyan(s.id),
        String(s.episodeIds.length),
        clip(s.intent, 60),
        s.root === '*' ? 'several' : clip(s.root.split(/[\\/]/).pop() ?? s.root, 20),
      ]),
    ]),
  );
  ctx.out(c.dim('Save one: rfx accept <id>   Never suggest it again: rfx dismiss <id>'));
}

export async function acceptCommand(
  ctx: Ctx,
  id: string,
  opts: { name?: string; global?: boolean; llm?: boolean; merge?: string; new?: boolean },
): Promise<number> {
  refreshSuggestions(ctx);
  const store = ctx.store();
  const s = store.findSuggestion(id);
  if (!s) {
    ctx.err(`No suggestion matches "${id}". \`rfx suggest\` lists them.`);
    return 1;
  }
  if (s.status === 'accepted') {
    ctx.err(`Already saved as ${s.script ?? 'a script'}.`);
    return 1;
  }
  if (opts.name !== undefined && !isValidName(opts.name)) {
    ctx.err('Script names use lowercase letters, digits and dashes, like `release-patch`.');
    return 1;
  }
  const episodes = s.episodeIds
    .map((e) => store.episode(e))
    .filter((e): e is Episode => e !== null);
  // A project suggestion is saved in the repo its runs came from, wherever rfx was started.
  const startedIn = ctx.cwd;
  if (s.root !== '*' && existsSync(s.root) && findRepoRoot(ctx.cwd) !== findRepoRoot(s.root))
    ctx = { ...ctx, cwd: s.root };
  const useLlm = opts.llm !== false && ctx.env.REFLEX_NO_LLM !== '1';

  const target = opts.merge ? findScript(opts.merge, ctx.cwd, ctx.env) : null;
  if (opts.merge && !target) {
    ctx.err(`No script named "${opts.merge}".`);
    return 1;
  }
  const overlap = target || opts.new ? null : findOverlap(ctx, episodes);
  if (overlap) {
    ctx.out(`These runs look like the existing script "${overlap.script.name}".`);
    ctx.out(`  Merge them in: rfx accept ${s.id} --merge ${overlap.script.name}`);
    ctx.out(`  Keep them separate: rfx accept ${s.id} --new`);
    return 3;
  }
  if (target) {
    const code = await mergeInto(ctx, target, episodes, useLlm, `rfx accept ${s.id} --new`);
    if (code === 0) {
      store.setSuggestionStatus(s.id, 'accepted', target.name);
      refreshSuggestions(ctx);
    }
    return code;
  }

  const compiled = compileCluster(episodes, opts.name ? { name: opts.name } : {});
  if (!compiled.ok) {
    const why = explainRefusal(compiled);
    // Runs of one judgment task are judgment one by one, too.
    const single =
      compiled.cause === 'judgment' ? null : await savableRun(ctx, episodes, startedIn);
    if (single) why.fix = single;
    if (ctx.json)
      ctx.out(
        JSON.stringify({
          status: 'refused',
          reason: compiled.reason,
          step: why.step,
          fix: why.fix,
        }),
      );
    else printNotSaved(ctx, why);
    return 2;
  }
  const scope: Scope = opts.global || s.root === '*' ? 'global' : 'project';
  const chosen = await pickVerified(ctx, scope, compiled);
  let source = chosen.source;
  if (useLlm) {
    try {
      await proposeNames(chosen.plan, claudeCli, { keepName: opts.name !== undefined });
      source = synthesize(chosen.plan);
      refreshCaseParams(chosen);
    } catch {
      // keep generated names
    }
  }
  const name = chosen.plan.name;
  if (findScript(name, ctx.cwd, ctx.env)) {
    ctx.err(
      `A script named "${name}" already exists. Save this one under another name: rfx accept ${s.id} --new --name ${name}-2`,
    );
    return 1;
  }
  if (!ctx.json)
    ctx.err(
      c.dim(`Compiled ${chosen.episodes.length} runs into ${name}; verifying each in a sandbox...`),
    );
  const promoted = await verifyAndPromote(ctx, { name, scope, source, cases: chosen.episodes });
  if (promoted.status !== 'verified') {
    const why = explainVerdict(promoted.verdict);
    const single = await savableRun(ctx, episodes, startedIn);
    if (single) why.fix = single;
    if (ctx.json)
      ctx.out(
        JSON.stringify(
          {
            status: promoted.status,
            verdict: promoted.verdict,
            draft: promoted.draft,
            step: why.step,
            fix: why.fix,
          },
          null,
          2,
        ),
      );
    else {
      printNotSaved(ctx, why);
      printDetails(ctx, promoted.verdict, promoted.draft);
    }
    return 1;
  }
  store.setSuggestionStatus(s.id, 'accepted', name);
  // Rewrite suggestions.json now, so the Stop hook never offers what was just saved.
  refreshSuggestions(ctx);
  const params = chosen.episodes[0]!.params;
  if (ctx.json)
    ctx.out(
      JSON.stringify(
        {
          status: 'verified',
          name,
          scope,
          file: promoted.file,
          params,
          verdict: promoted.verdict.summary,
        },
        null,
        2,
      ),
    );
  else {
    printSaved(
      ctx,
      'Saved',
      name,
      scope,
      promoted.verdict.summary,
      chosen.plan,
      params,
      promoted.file,
    );
    for (const n of compiled.notes) ctx.out(c.dim(`  ${n}`));
  }
  return 0;
}

export function dismissCommand(ctx: Ctx, id: string): number {
  refreshSuggestions(ctx);
  const store = ctx.store();
  const s = store.findSuggestion(id);
  if (!s) {
    ctx.err(`No suggestion matches "${id}".`);
    return 1;
  }
  store.setSuggestionStatus(s.id, 'dismissed');
  refreshSuggestions(ctx);
  ctx.out(
    ctx.json
      ? JSON.stringify({ dismissed: s.id })
      : `Dismissed. Reflex will not suggest "${clip(s.intent, 50)}" again.`,
  );
  return 0;
}

/** One line on stderr about a new repeat in this folder, shown once (the "next rfx" path). */
export function maybeTip(ctx: Ctx): void {
  if (ctx.json || ctx.env.REFLEX_NO_TIPS === '1') return;
  const item = pendingSuggestion(ctx.cwd, ctx.env);
  if (!item) return;
  markShown(item.id, ctx.env);
  ctx.err(c.dim(suggestionLine(item)));
}
