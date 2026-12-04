import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { similar } from '@reflex/compiler/cluster';
import type { EpisodeCassette } from '@reflex/compiler/compile';
import { fingerprint } from '@reflex/compiler/fingerprint';
import type { ClusterCandidate } from '@reflex/compiler/unify';
import { homePaths, safeFileName } from '@reflex/core/home';
import type { Episode } from '@reflex/core/ir';
import { decide, extractParams, Router, readCards } from '@reflex/router';
import type { Cassette } from '@reflex/runtime/runner';
import { type Verdict, verifyAll } from '@reflex/verifier';
import { writeCard } from './cards.ts';
import type { Ctx } from './env.ts';
import { libraryRoots, listScripts, type Scope, type ScriptEntry } from './library.ts';
import { loadScript } from './loader.ts';

/** One recorded run a script must reproduce; stored as its regression test. */
export interface Case {
  episode: Episode;
  params: Record<string, unknown>;
  cassette: EpisodeCassette;
  literalSource: string;
  /** `outcome`: this run took other steps to the same result; only the result must match. */
  compare?: 'outcome';
}

/** Episode ids a script was built and verified from (its regression suite). */
export function scriptEpisodeIds(entry: ScriptEntry): string[] {
  const dir = join(entry.dir, 'tests');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      try {
        const id = (JSON.parse(readFileSync(join(dir, f), 'utf8')) as { episode?: unknown })
          .episode;
        return typeof id === 'string' ? [id] : [];
      } catch {
        return [];
      }
    });
}

/** An existing script whose recorded runs look like a repeat of these episodes. */
/**
 * The existing script these runs already belong to, if any: one recorded from any of them, or
 * one the router would run for every one of their prompts (scripts saved before Reflex kept
 * recorded runs have only their card to go on).
 */
export function coveredBy(ctx: Ctx, cwd: string, episodes: Episode[]): string | null {
  const scripts = listScripts(cwd, ctx.env);
  for (const sc of scripts) {
    const ids = scriptEpisodeIds(sc);
    if (episodes.some((e) => ids.includes(e.id))) return sc.name;
  }
  const { cards } = readCards(cwd, ctx.env);
  if (cards.length === 0) return null;
  const router = new Router(cards);
  const picks = episodes.map((e) => {
    const d = decide(router, e.prompts[0] ?? '', extractParams);
    return d.kind === 'run' ? d.card.name : null;
  });
  return picks[0] && picks.every((n) => n === picks[0]) ? picks[0] : null;
}

export function findOverlap(
  ctx: Ctx,
  episodes: Episode[],
): { script: ScriptEntry; episodes: Episode[] } | null {
  const store = ctx.store();
  const fresh = episodes.map(fingerprint);
  const scripts = listScripts(ctx.cwd, ctx.env);
  const ownOf = (script: ScriptEntry) =>
    scriptEpisodeIds(script)
      .map((id) => store.episode(id))
      .filter((e): e is Episode => e !== null);
  for (const script of scripts) {
    const ids = scriptEpisodeIds(script);
    // Already recorded from one of these runs: the same task, so a merge, not a new script.
    const own = ownOf(script).filter((e) => !episodes.some((x) => x.id === e.id));
    if (episodes.some((e) => ids.includes(e.id))) return { script, episodes: own };
    if (own.some((e) => fresh.some((f) => similar(f, fingerprint(e)).repeat)))
      return { script, episodes: own };
  }
  // Scripts with no recorded runs (hand-written, or saved before runs were kept): ask the router.
  const name = coveredBy(ctx, ctx.cwd, episodes);
  const script = name ? scripts.find((x) => x.name === name) : undefined;
  return script ? { script, episodes: ownOf(script) } : null;
}

export interface PromoteInput {
  name: string;
  scope: Scope;
  source: string;
  cases: Case[];
  /** Replace this script (merge); its previous version is kept under `versions/`. */
  replace?: ScriptEntry;
  /** `extends` for tweaks: the recorded runs must still happen, additions are allowed. */
  compare?: 'same' | 'extends';
  /** Check only; never write to the library (the caller decides after seeing the verdict). */
  dryRun?: boolean;
}

export type PromoteResult =
  | { status: 'verified'; file: string; verdict: Verdict }
  | { status: 'rejected' | 'inconclusive'; draft: string; verdict: Verdict }
  /** Verified, but `dryRun` asked not to save it. */
  | { status: 'checked'; draft: string; verdict: Verdict };

/**
 * Runs that took different steps compile to one candidate per run. Return the first candidate
 * that reproduces every recorded run in the sandbox; if none does, return the first, so the
 * caller's own verification reports why. A single candidate is returned without a check.
 */
export async function pickVerified(
  ctx: Ctx,
  scope: Scope,
  result: ClusterCandidate & { alternatives?: ClusterCandidate[] },
): Promise<ClusterCandidate> {
  if (!result.alternatives?.length) return result;
  for (const cand of [result, ...result.alternatives]) {
    const check = await verifyAndPromote(ctx, {
      name: cand.plan.name,
      scope,
      source: cand.source,
      cases: cand.episodes,
      dryRun: true,
    });
    if (check.status === 'checked') return cand;
  }
  return result;
}

/** Verify a compiled script against every case; only a verified script reaches the library. */
export async function verifyAndPromote(ctx: Ctx, input: PromoteInput): Promise<PromoteResult> {
  const drafts = join(homePaths(ctx.env).root, 'drafts');
  const draft = join(drafts, input.name);
  rmSync(draft, { recursive: true, force: true });
  mkdirSync(draft, { recursive: true });
  writeFileSync(join(drafts, 'package.json'), '{ "private": true, "type": "module" }\n');
  writeFileSync(join(draft, 'script.ts'), input.source);
  for (const [i, c] of input.cases.entries())
    writeFileSync(join(draft, `reference-${i}.ts`), c.literalSource);

  const candidate = await loadScript(join(draft, 'script.ts'));
  const episodes = [];
  for (const [i, c] of input.cases.entries()) {
    episodes.push({
      reference: await loadScript(join(draft, `reference-${i}.ts`)),
      params: c.params,
      cassette: c.cassette as unknown as Cassette,
      root: c.episode.repo.root,
      head: c.episode.repo.head,
      ...(c.compare ? { compare: c.compare } : {}),
    });
  }
  const verdict = await verifyAll({
    candidate,
    episodes,
    ...(input.compare ? { compare: input.compare } : {}),
  });
  const tests = input.cases.map((c) => ({
    episode: c.episode.id,
    prompt: c.episode.prompts,
    params: c.params,
    cassette: c.cassette,
    reference: c.literalSource,
    ...(c.compare ? { compare: c.compare } : {}),
    verdict: { status: verdict.status, summary: verdict.summary, at: new Date().toISOString() },
  }));
  if (verdict.status !== 'verified' || input.dryRun) {
    writeFileSync(join(draft, 'verdict.json'), `${JSON.stringify({ verdict, tests }, null, 2)}\n`);
    if (verdict.status === 'verified')
      return { status: 'checked', draft: join(draft, 'script.ts'), verdict };
    return { status: verdict.status, draft: join(draft, 'script.ts'), verdict };
  }

  const dir = input.replace?.dir ?? join(libraryRoots(ctx.cwd, ctx.env)[input.scope], input.name);
  mkdirSync(join(dir, 'tests'), { recursive: true });
  const pkg = join(dir, '..', '..', 'package.json');
  if (!existsSync(pkg)) writeFileSync(pkg, '{ "private": true, "type": "module" }\n');
  if (input.replace && existsSync(input.replace.file)) {
    mkdirSync(join(dir, 'versions'), { recursive: true });
    const n = existsSync(join(dir, 'versions')) ? readdirSync(join(dir, 'versions')).length + 1 : 1;
    copyFileSync(input.replace.file, join(dir, 'versions', `v${n}.ts`));
  }
  copyFileSync(join(draft, 'script.ts'), join(dir, 'script.ts'));
  for (const t of tests)
    writeFileSync(
      join(dir, 'tests', `${safeFileName(t.episode)}.json`),
      `${JSON.stringify(t, null, 2)}\n`,
    );
  rmSync(draft, { recursive: true, force: true });
  // The router's view of the script (parameters, recorded prompts), so `rfx <task>` finds it.
  await writeCard({
    name: input.name,
    scope: input.scope,
    dir,
    file: join(dir, 'script.ts'),
    description: '',
  });
  return { status: 'verified', file: join(dir, 'script.ts'), verdict };
}
