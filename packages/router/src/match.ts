import { canonicalWord, contentWords } from '@reflex/core/words';
import type { ScriptCard } from './card.ts';

/**
 * Picks the script a prompt asks for, precision first. Two rankers over the same small
 * library (tens to hundreds of scripts, so a brute-force scan is fine):
 *
 * 1. BM25 over each script's words (name, description, recorded prompts, aliases).
 * 2. Phrase fit: the best weighted F1 between the prompt and one phrase of the script (its
 *    name, description, or a recorded prompt with the parameter values taken out), where
 *    rare words count more (IDF), so "add" or "update" alone never decides a match.
 *
 * Ranks are fused with reciprocal rank fusion. Only a clear winner runs: its phrase fit must
 * pass `run` and beat the next script by `margin`; otherwise the top few are offered.
 */

export interface MatchThresholds {
  /** Phrase fit needed to run without asking. */
  run: number;
  /** How far the winner's fit must be above the runner-up's. */
  margin: number;
  /** Phrase fit needed to be listed as a candidate at all. */
  candidate: number;
}

export const DEFAULT_MATCH: MatchThresholds = { run: 0.64, margin: 0.15, candidate: 0.3 };

export interface Candidate {
  card: ScriptCard;
  fit: number;
  bm25: number;
}

export type RouteDecision =
  | { kind: 'run'; card: ScriptCard; fit: number; exact: boolean; rest: string }
  | { kind: 'ask'; candidates: Candidate[] }
  | { kind: 'none' };

/** Raw tokens of a prompt, punctuation at the ends stripped, for exact-name and value checks. */
export function rawTokens(text: string): string[] {
  return text
    .split(/\s+/)
    .map((t) => t.replace(/^[("'`[]+|[)"'`\],.;:!?]+$/g, ''))
    .filter(Boolean);
}

function valueStrings(params: Record<string, unknown>): string[] {
  return Object.values(params)
    .flatMap((v) => (Array.isArray(v) ? v : [v]))
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .map((v) => String(v).toLowerCase())
    .filter((v) => v.length > 0);
}

const VALUE_TOKEN =
  /^(v?\d+(\.\d+)+([-+][\w.]+)?|-?\d+(\.\d+)?(px|ms|s|kb|mb)?|https?:\/\/\S+|(\.{0,2}\/|~\/)?[\w.-]+([/\\][\w.@-]+)+\/?)$/i;

/**
 * Words a prompt uses to say what to do, without the values it passes: quoted text, versions,
 * numbers, paths and URLs are parameters, not intent.
 */
export function intentOf(text: string): string[] {
  const unquoted = text.replace(/"[^"]*"|'[^']{2,}'|`[^`]*`/g, ' ');
  return contentWords(
    rawTokens(unquoted)
      .filter((t) => !VALUE_TOKEN.test(t) && !t.startsWith('-'))
      .join(' '),
  );
}

/** A recorded prompt without its parameter values: "tag v2.3.0 and push" gives "tag and push". */
export function withoutValues(prompt: string, params: Record<string, unknown>): string {
  const values = new Set(valueStrings(params));
  return rawTokens(prompt)
    .filter((t) => !values.has(t.toLowerCase()))
    .join(' ');
}

interface Doc {
  card: ScriptCard;
  words: Map<string, number>;
  length: number;
  phrases: Set<string>[];
  /** Words that stand for parameter values (enum options), explained but not required. */
  values: Set<string>;
}

function nameWords(name: string): string[] {
  return name
    .split('-')
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w))
    .map(canonicalWord);
}

function buildDoc(card: ScriptCard): Doc {
  const phrases: string[][] = [
    nameWords(card.name),
    contentWords(card.description),
    ...card.aliases.map((a) => [...nameWords(a), ...contentWords(a)]),
    ...card.examples.map((e) => intentOf(withoutValues(e.prompt, e.params))),
  ].filter((p) => p.length > 0);
  const words = new Map<string, number>();
  for (const p of phrases) for (const w of p) words.set(w, (words.get(w) ?? 0) + 1);
  for (const p of card.params)
    for (const w of nameWords(p.name)) if (!words.has(w)) words.set(w, 1);
  const values = new Set(
    card.params.flatMap((p) => (p.values ?? []).map((v) => canonicalWord(v.toLowerCase()))),
  );
  return {
    card,
    words,
    length: [...words.values()].reduce((a, b) => a + b, 0),
    phrases: phrases.map((p) => new Set(p)),
    values,
  };
}

export class Router {
  readonly docs: Doc[];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;

  constructor(cards: ScriptCard[]) {
    this.docs = cards.map(buildDoc);
    for (const d of this.docs)
      for (const w of d.words.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
    this.avgLength = this.docs.reduce((a, d) => a + d.length, 0) / Math.max(1, this.docs.length);
  }

  idf(w: string): number {
    const n = this.docs.length;
    const df = this.df.get(w) ?? 0;
    // Words no script uses are informative too: they say the prompt is about something else.
    return Math.log(1 + (n + 1) / (df + 0.5));
  }

  bm25(query: string[], d: Doc): number {
    const k1 = 1.2;
    const b = 0.75;
    let s = 0;
    for (const w of new Set(query)) {
      const tf = d.words.get(w) ?? 0;
      if (!tf) continue;
      s += (this.idf(w) * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * d.length) / this.avgLength));
    }
    return s;
  }

  /** Best weighted F1 between the prompt's words and one of the script's phrases. */
  fit(query: string[], d: Doc): number {
    const q = new Set(query.filter((w) => !d.values.has(w)));
    if (q.size === 0) return 0;
    const weight = (ws: Iterable<string>) => {
      let s = 0;
      for (const w of ws) s += this.idf(w);
      return s;
    };
    const qWeight = weight(q);
    // Precision: how much of the prompt the script explains anywhere in its words.
    const explained = weight([...q].filter((w) => d.words.has(w)));
    const precision = explained / qWeight;
    let best = 0;
    for (const p of d.phrases) {
      const shared = weight([...p].filter((w) => q.has(w)));
      const recall = shared / weight(p);
      if (recall + precision === 0) continue;
      best = Math.max(best, (2 * precision * recall) / (precision + recall));
    }
    return best;
  }

  /** Exact script name (or alias) at the start of the prompt: `tag-push v2.4.0`. */
  exact(text: string): { card: ScriptCard; rest: string } | null {
    const first = rawTokens(text)[0]?.toLowerCase();
    if (!first) return null;
    // The rest keeps its quotes, so `--title "Launch day"` stays one value.
    const rest = text.trim().replace(/^\S+\s*/, '');
    for (const d of this.docs) {
      const names = [d.card.name, ...d.card.aliases.map((a) => a.toLowerCase())];
      if (!names.includes(first)) continue;
      // Built-in names are ordinary words ("check", "format"): they count as the script's name
      // only when the rest is parameters ("release minor"), not a sentence about something else.
      if (
        d.card.scope === 'builtin' &&
        !intentOf(rest).every((w) => d.words.has(w) || d.values.has(w))
      )
        continue;
      return { card: d.card, rest };
    }
    return null;
  }

  rank(text: string): Candidate[] {
    const query = intentOf(text);
    const scored = this.docs.map((d) => ({
      card: d.card,
      fit: this.fit(query, d),
      bm25: this.bm25(query, d),
    }));
    // On equal fit, the user's own scripts come first.
    const own = (c: Candidate) => (c.card.scope === 'builtin' ? 1 : 0);
    const byFit = [...scored].sort((a, b) => b.fit - a.fit);
    const byBm25 = [...scored].sort((a, b) => b.bm25 - a.bm25);
    const rrf = new Map<Candidate, number>();
    for (const list of [byFit, byBm25])
      list.forEach((c, i) => {
        rrf.set(c, (rrf.get(c) ?? 0) + 1 / (60 + i));
      });
    return scored
      .filter((c) => c.fit > 0 || c.bm25 > 0)
      .sort((a, b) => rrf.get(b)! - rrf.get(a)! || b.fit - a.fit || own(a) - own(b));
  }

  route(text: string, t: MatchThresholds = DEFAULT_MATCH): RouteDecision {
    const exact = this.exact(text);
    if (exact) return { kind: 'run', card: exact.card, fit: 1, exact: true, rest: exact.rest };
    const ranked = this.rank(text);
    const [top] = ranked;
    if (!top) return { kind: 'none' };
    // The user's own script beats a built-in one that fits about as well: it encodes how they
    // work. (A built-in still has to beat every user script by the margin to run.)
    const rivals = ranked
      .slice(1)
      .filter((c) => !(top.card.scope !== 'builtin' && c.card.scope === 'builtin'));
    const bestOther = Math.max(0, ...rivals.map((c) => c.fit));
    if (top.fit >= t.run && top.fit - bestOther >= t.margin && top.fit >= bestOther)
      return { kind: 'run', card: top.card, fit: top.fit, exact: false, rest: text };
    const candidates = ranked.filter((c) => c.fit >= t.candidate).slice(0, 3);
    return candidates.length ? { kind: 'ask', candidates } : { kind: 'none' };
  }
}

/**
 * Route and extract together. A non-exact match that leaves a required parameter unfilled is
 * downgraded to a question: every recorded prompt for that script named a value, so a prompt
 * without one is weaker evidence than its words alone suggest ("release notes guidelines").
 */
export function decide(
  router: Router,
  text: string,
  extract: (text: string, card: ScriptCard) => { missing: string[] },
  t: MatchThresholds = DEFAULT_MATCH,
): RouteDecision {
  const d = router.route(text, t);
  if (d.kind !== 'run' || d.exact || d.fit >= SURE) return d;
  if (extract(d.rest, d.card).missing.length === 0) return d;
  return {
    kind: 'ask',
    candidates: router
      .rank(text)
      .filter((c) => c.fit >= t.candidate)
      .slice(0, 3),
  };
}

/** A phrase fit this high means the prompt is nearly a recorded prompt. */
export const SURE = 0.8;
