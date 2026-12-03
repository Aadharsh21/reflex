import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homePaths } from '@reflex/core/home';
import { checkPatch, lineDiff, proposeTweak } from '@reflex/healer';
import { claudeCli, type LlmBackend } from '@reflex/llm';
import type { DefinedReflex } from '@reflex/runtime';
import { writeCard } from '../cards.ts';
import type { Ctx } from '../env.ts';
import { c } from '../format.ts';
import { readCases, replaceWithVersion, shapeOf } from '../heal.ts';
import { ejectScript, findScript, isUserEntry, type Scope, type ScriptEntry } from '../library.ts';
import { loadScript } from '../loader.ts';
import { verifyAndPromote } from '../promote.ts';

/**
 * `rfx tweak <name> "<change>"` (F7.5): one capped call applies the change, then the recorded
 * runs are replayed against it: everything they did must still happen, in order, and the
 * additions are shown. Saved as a new version; `rfx rollback` undoes it.
 */
export async function tweakCommand(
  ctx: Ctx,
  name: string,
  request: string,
  opts: { yes?: boolean; llm?: LlmBackend },
): Promise<number> {
  const found = findScript(name, ctx.cwd, ctx.env);
  if (!found) {
    ctx.err(`No script named "${name}". \`rfx list\` shows your scripts.`);
    return 1;
  }
  if (!request.trim()) {
    ctx.err('Say what to change, for example: rfx tweak tag-push "also push to the backup remote"');
    return 1;
  }
  if (ctx.env.REFLEX_NO_LLM === '1') {
    ctx.err('Tweaks need Claude (REFLEX_NO_LLM is set).');
    return 1;
  }
  // A built-in script is copied into the global library first; the copy is what changes.
  let entry: ScriptEntry & { scope: Scope };
  if (isUserEntry(found)) entry = found;
  else {
    entry = ejectScript(found, 'global', ctx.cwd, ctx.env) as ScriptEntry & { scope: Scope };
    if (!ctx.json)
      ctx.err(
        c.dim(
          `${name} is built in; changing your own copy (rfx rm ${name} goes back to the built-in one).`,
        ),
      );
  }
  const before = readFileSync(entry.file, 'utf8');
  const def: DefinedReflex = await loadScript(entry.file);
  const was = shapeOf(def);
  const cases = readCases(ctx, entry);
  const drafts = join(homePaths(ctx.env).root, 'drafts', `${name}-tweak`);
  const clean = (t: string) => t.replace(/[.\s]+$/, '');
  let feedback = '';
  let spent = 0;

  // One retry: a change that fails a check goes back to Claude once, with the reason.
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (!ctx.json)
      ctx.err(
        c.dim(attempt === 1 ? `Asking Claude to change ${name}…` : `Asking again: ${feedback}`),
      );
    let p: Awaited<ReturnType<typeof proposeTweak>>;
    try {
      p = await proposeTweak(opts.llm ?? claudeCli, {
        script: name,
        source: before,
        request: feedback
          ? `${request}\n(An earlier attempt was rejected: ${feedback}. Fix that.)`
          : request,
      });
    } catch (err) {
      ctx.err(`No change made: ${(err as Error).message}`);
      return 1;
    }
    spent += p.usage.costUsd;
    if (p.source.trim() === before.trim()) {
      ctx.err(`Claude found nothing to change (${p.explanation || 'no reason given'}).`);
      return 1;
    }
    rmSync(drafts, { recursive: true, force: true });
    mkdirSync(drafts, { recursive: true });
    writeFileSync(join(drafts, '..', 'package.json'), '{ "private": true, "type": "module" }\n');
    writeFileSync(join(drafts, 'script.ts'), p.source);
    let candidate: DefinedReflex;
    try {
      candidate = await loadScript(join(drafts, 'script.ts'));
    } catch (err) {
      feedback = `the script does not load (${clean((err as Error).message)})`;
      continue;
    }
    const now = shapeOf(candidate);
    // A tweak may add optional parameters; it may not drop or rename existing ones.
    const kept = { ...now, params: now.params.filter((x) => was.params.includes(x)) };
    const problems = checkPatch(
      { source: before, shape: was },
      { source: p.source, shape: kept },
    ).filter((x) => x !== 'it widened the effects');
    if (problems.length) {
      feedback = problems.join('; ');
      continue;
    }
    const wider = now.effects.filter((e) => !was.effects.includes(e));
    const diff = lineDiff(before, p.source);
    if (!ctx.json) ctx.err(diff.map((l) => (l.startsWith('+') ? c.green(l) : c.red(l))).join('\n'));
    if (wider.length && !opts.yes) {
      ctx.err(
        c.yellow(
          `This change lets ${name} do more: ${wider.join(', ')}. Run again with --yes to accept it. Nothing saved.`,
        ),
      );
      return 2;
    }

    let checked = 'no recorded runs to check against';
    let added: string[] = [];
    if (cases.length) {
      const r = await verifyAndPromote(ctx, {
        name: `${name}-tweak`,
        scope: entry.scope,
        source: p.source,
        cases,
        compare: 'extends',
        dryRun: true,
      });
      if (r.status !== 'checked') {
        feedback = clean(r.verdict.mismatches.slice(0, 3).join('; ') || r.verdict.summary);
        continue;
      }
      added = r.verdict.added ?? [];
      checked = `the ${cases.length} recorded run${cases.length === 1 ? '' : 's'} still do everything they did`;
    }
    replaceWithVersion(entry, p.source);
    rmSync(drafts, { recursive: true, force: true });
    await writeCard(entry);
    if (ctx.json) {
      ctx.out(
        JSON.stringify(
          { name, explanation: p.explanation, added, checked, attempts: attempt, costUsd: spent },
          null,
          2,
        ),
      );
      return 0;
    }
    ctx.err(
      `${c.green('✓')} Tweaked ${c.bold(name)}: ${p.explanation} ${c.dim(`($${spent.toFixed(4)})`)}`,
    );
    if (added.length) ctx.err(`  adds: ${added.join(', ')}`);
    ctx.err(c.dim(`  ${checked}. \`rfx rollback ${name}\` puts back the previous version.`));
    return 0;
  }
  rmSync(drafts, { recursive: true, force: true });
  ctx.err(`Rejected the change: ${feedback}. Nothing saved.`);
  return 1;
}
