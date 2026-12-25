import type { Episode } from '@reflex/core/ir';
import {
  type Fingerprint,
  fingerprint,
  jaccard,
  minhashSimilarity,
  usefulActions,
} from './fingerprint.ts';
import { replayable } from './normalize.ts';

/**
 * Repeat detection: episodes whose structure and intent are both similar are linked, and
 * linked groups of two or more become suggestions. Thresholds are tuned on the seeded dataset
 * in `test/cluster.test.ts` and recorded in ADR 0012.
 */

export interface ClusterOptions {
  /** Minimum MinHash similarity of structure. */
  structure?: number;
  /** Minimum intent similarity when structure is at least `structure`. */
  intent?: number;
  /** Structure this similar is a repeat on weaker intent evidence. */
  strongStructure?: number;
  strongIntent?: number;
}

export const DEFAULT_THRESHOLDS: Required<ClusterOptions> = {
  structure: 0.55,
  intent: 0.3,
  strongStructure: 0.85,
  strongIntent: 0.15,
};

export interface Cluster {
  /** Stable id: derived from the earliest episode in the cluster. */
  id: string;
  episodes: Episode[];
  intent: string;
  /** Lowest pairwise structural similarity inside the cluster. */
  cohesion: number;
}

const SAVE_REQUEST = /(?:\/reflex:save|\brfx(?:\.mjs["']?)?\s+(?:save|accept)\b)/;

/** Episodes worth looking at: finished, did something, not a request to save. */
export function eligible(ep: Episode): boolean {
  if (ep.outcome === 'failed') return false;
  if (ep.prompts.some((p) => SAVE_REQUEST.test(p))) return false;
  if (ep.actions.some((a) => SAVE_REQUEST.test(String(a.args.command ?? '')))) return false;
  return usefulActions(ep).some(
    (a) =>
      a.kind === 'write' ||
      a.kind === 'edit' ||
      (a.kind === 'shell' && a.effect !== 'read' && a.effect !== 'pure'),
  );
}

export function similar(
  a: Fingerprint,
  b: Fingerprint,
  t: Required<ClusterOptions> = DEFAULT_THRESHOLDS,
): { repeat: boolean; structure: number; intent: number } {
  const structure = minhashSimilarity(a.structure, b.structure);
  const intent = jaccard(a.intent, b.intent);
  const repeat =
    (structure >= t.structure && intent >= t.intent) ||
    (structure >= t.strongStructure && intent >= t.strongIntent);
  return { repeat, structure, intent };
}

/** Words of a prompt, quoted spans kept whole, trailing punctuation dropped. */
export const words = (text: string) =>
  [...text.matchAll(/"[^"]*"|'[^']*'|`[^`]*`|\S+/g)].map((m) => m[0].replace(/[.,;:!?)]+$/, ''));

/**
 * The same request with different values: "sort data/a.txt" and "sort data/b.txt". Prompts of
 * the same length where at most a quarter of the words differ, position by position. Real
 * Claude Code runs of one task can take very different steps (a `sort -u` one time, a rewrite
 * of the file the next), so the request itself is the strongest sign of a repeat.
 */
export function sameRequest(a: string, b: string): boolean {
  const x = words(a.trim());
  const y = words(b.trim());
  if (x.length !== y.length || x.length < 5) return false;
  let differ = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) differ++;
  return differ <= x.length * 0.25;
}

const sameFolder = (a: string, b: string) =>
  a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

export function findRepeats(episodes: Episode[], opts: ClusterOptions = {}): Cluster[] {
  const t = { ...DEFAULT_THRESHOLDS, ...opts };
  const eps = episodes
    .filter(eligible)
    .sort((a, b) => a.startedAt - b.startedAt)
    .map(replayable);
  const fps = eps.map(fingerprint);
  const parent = eps.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  // Banded LSH would avoid the quadratic loop; at a few thousand episodes the plain loop
  // takes milliseconds, so it stays simple.
  for (let i = 0; i < eps.length; i++) {
    for (let j = i + 1; j < eps.length; j++) {
      if (eps[i]!.sessionId === eps[j]!.sessionId && eps[i]!.index === eps[j]!.index) continue;
      const a = eps[i]!;
      const b = eps[j]!;
      const request =
        sameFolder(a.repo.root, b.repo.root) &&
        a.prompts.length > 0 &&
        sameRequest(a.prompts.join('\n'), b.prompts.join('\n'));
      if (request || similar(fps[i]!, fps[j]!, t).repeat) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, number[]>();
  eps.forEach((_, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });
  const clusters: Cluster[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    let cohesion = 1;
    for (const i of members)
      for (const j of members)
        if (i < j)
          cohesion = Math.min(cohesion, minhashSimilarity(fps[i]!.structure, fps[j]!.structure));
    const list = members.map((i) => eps[i]!);
    clusters.push({
      id: `c-${list[0]!.id.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 40)}`,
      episodes: list,
      intent: list.at(-1)!.prompts[0] ?? list.at(-1)!.intent,
      cohesion,
    });
  }
  return clusters.sort((a, b) => b.episodes.length - a.episodes.length);
}
