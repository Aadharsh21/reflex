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
  /** The right words, but the script has no parameter for these values of the request. */
  | { kind: 'fixed'; card: ScriptCard; values: string[] }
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

/** `"Say \"hi\""` is one text; `"C:\dir\"` ends at its last quote. */
export const QUOTED =
  /"((?:[^"\\]|\\[^"]|\\"(?=[^"]*"))+)"(?=[\s.,;:!?)]|$)|"([^"]+)"|'([^']{2,})'|`([^`]+)`/g;

const VALUE_TOKEN =
  /^(v?\d+(\.\d+)+([-+][\w.]+)?|-?\d+(\.\d+)?(px|ms|s|kb|mb)?|https?:\/\/\S+|(\.{0,2}\/|~\/)?[\w.-]+([/\\][\w.@-]+)+\/?)$/i;
/**
 * File names (`sales.csv`), dotted keys (`cart.shipping`) and code identifiers (`getUser`,
 * `UserCard`, `user_id`) are values too.
 */
const NAME_TOKEN =
  /^(?:[\w-]+\.(?:[a-z]{1,4}\d?|gz|json|yaml|toml|lock)|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+|[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*_[a-z0-9_]+)$/;

/**
 * Words a prompt uses to say what to do, without the values it passes: quoted text, versions,
 * numbers, paths and URLs are parameters, not intent.
 */
export function intentOf(text: string): string[] {
  const unquoted = text.replace(QUOTED, ' ').replace(/""/g, ' ');
  return contentWords(
    rawTokens(unquoted)
      .filter((t) => !VALUE_TOKEN.test(t) && !NAME_TOKEN.test(t) && !t.startsWith('-'))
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
  /** Names, aliases and example prompts only (no description): what built-ins match against. */
  named: Set<string>[];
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
  const enums = new Set(card.params.filter((p) => p.type === 'enum').map((p) => p.name));
  // For the strict (built-in) match, option words stay in the phrase: "run the tests" is
  // evidence for the check script's tests option, not a value to ignore.
  const freeValues = (params: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(params).filter(([k]) => !enums.has(k)));
  const named: string[][] = [
    nameWords(card.name),
    ...card.aliases.map((a) => [...nameWords(a), ...contentWords(a)]),
    ...card.examples.map((e) => intentOf(withoutValues(e.prompt, freeValues(e.params)))),
  ].filter((p) => p.length > 0);
  const phrases: string[][] = [
    nameWords(card.name),
    contentWords(card.description),
    ...named.slice(1),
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
    named: named.map((p) => new Set(p)),
    values,
  };
}

/** One collection of scripts with its own word statistics. */
class Index {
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

  private weight(ws: Iterable<string>): number {
    let s = 0;
    for (const w of ws) s += this.idf(w);
    return s;
  }

  /** Best weighted F1 between the prompt's words and one of the script's phrases. */
  fit(query: string[], d: Doc): number {
    const q = new Set(query.filter((w) => !d.values.has(w)));
    if (q.size === 0) return 0;
    const qWeight = this.weight(q);
    // Precision: how much of the prompt the script explains anywhere in its words.
    const explained = this.weight([...q].filter((w) => d.words.has(w)));
    const precision = explained / qWeight;
    let best = 0;
    for (const p of d.phrases) {
      const shared = this.weight([...p].filter((w) => q.has(w)));
      const recall = shared / this.weight(p);
      if (recall + precision === 0) continue;
      best = Math.max(best, (2 * precision * recall) / (precision + recall));
    }
    return best;
  }

  /**
   * Phrase-only fit for built-in scripts: the prompt must match one of the script's own names,
   * aliases or example prompts closely (precision against that phrase, not the whole card).
   * Built-in cards describe broad chores in prose, so their whole vocabulary explains too much.
   */
  strictFit(query: string[], d: Doc): number {
    const q = new Set(query);
    if (q.size === 0) return 0;
    const qWeight = this.weight(q);
    let best = 0;
    for (const p of d.named) {
      const shared = this.weight([...p].filter((w) => q.has(w)));
      if (shared === 0) continue;
      const precision = shared / qWeight;
      const recall = shared / this.weight(p);
      best = Math.max(best, (2 * precision * recall) / (precision + recall));
    }
    return best;
  }

  rank(query: string[], strict: boolean): Candidate[] {
    const scored = this.docs.map((d) => ({
      card: d.card,
      fit: strict ? this.strictFit(query, d) : this.fit(query, d),
      bm25: this.bm25(query, d),
    }));
    const byFit = [...scored].sort((a, b) => b.fit - a.fit);
    const byBm25 = [...scored].sort((a, b) => b.bm25 - a.bm25);
    const rrf = new Map<Candidate, number>();
    for (const list of [byFit, byBm25])
      list.forEach((c, i) => {
        rrf.set(c, (rrf.get(c) ?? 0) + 1 / (60 + i));
      });
    return scored
      .filter((c) => c.fit > 0 || c.bm25 > 0)
      .sort((a, b) => rrf.get(b)! - rrf.get(a)! || b.fit - a.fit);
  }
}

/** A user script fitting this well makes a built-in ask instead of run. */
const OWN_CLOSE = 0.55;

/** Built-in scripts run only on a close match to one of their own phrases. */
export const BUILTIN_MATCH: MatchThresholds = { run: 0.8, margin: 0.15, candidate: 0.4 };

/** Questions about something ("what is a pull request", "explain rebase") never run a built-in. */
const QUESTION =
  /^\s*(?:(?:what|who|which)\s+(?:is|are|was|were)\b|(?:explain|describe|teach me|tell me about)\b|how\s+(?:do|does|can|could|should|would)\s+(?:i|you|we|one|it)\b)/i;

/** A question about something rather than a request to do it. */
export function isQuestion(text: string): boolean {
  return QUESTION.test(text);
}

export class Router {
  /** The user's own scripts (project and global): routed exactly as they always were. */
  private readonly own: Index;
  /** Scripts that ship with Reflex: a separate index and a stricter match. */
  private readonly builtin: Index;

  constructor(cards: ScriptCard[]) {
    this.own = new Index(cards.filter((c) => c.scope !== 'builtin'));
    this.builtin = new Index(cards.filter((c) => c.scope === 'builtin'));
  }

  get docs(): Doc[] {
    return [...this.own.docs, ...this.builtin.docs];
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
      // Built-in names are ordinary words ("check", "format", "release"): they count as the
      // name only when the rest is parameter values ("release minor"), not more words.
      if (d.card.scope === 'builtin') {
        const params = new Set(d.card.params.flatMap((p) => nameWords(p.name)));
        if (!intentOf(rest).every((w) => d.values.has(w) || params.has(w))) continue;
      }
      return { card: d.card, rest };
    }
    return null;
  }

  /** Candidates from both collections, best fit first; the user's own first on a tie. */
  rank(text: string): Candidate[] {
    const query = intentOf(text);
    const own = this.own.rank(query, false);
    const builtin = this.builtin.rank(query, true);
    return [...own, ...builtin].sort(
      (a, b) =>
        b.fit - a.fit ||
        (a.card.scope === 'builtin' ? 1 : 0) - (b.card.scope === 'builtin' ? 1 : 0),
    );
  }

  route(text: string, t: MatchThresholds = DEFAULT_MATCH): RouteDecision {
    const query = intentOf(text);
    const own = this.own.rank(query, false);
    const top = own[0];
    const exact = this.exact(text);
    // A user script named exactly, or a built-in named exactly unless a user script fits the
    // whole prompt well ("format and lint" when you have a format-and-lint script of your own).
    if (exact && (exact.card.scope !== 'builtin' || (top?.fit ?? 0) < t.run))
      return { kind: 'run', card: exact.card, fit: 1, exact: true, rest: exact.rest };
    if (top) {
      const bestOther = Math.max(0, ...own.slice(1).map((c) => c.fit));
      if (top.fit >= t.run && top.fit - bestOther >= t.margin)
        return { kind: 'run', card: top.card, fit: top.fit, exact: false, rest: text };
    }
    const builtin = this.builtin.rank(query, true);
    const b = builtin[0];
    if (b && !QUESTION.test(text)) {
      const bt = BUILTIN_MATCH;
      const bOther = Math.max(0, ...builtin.slice(1).map((c) => c.fit));
      // A user script that fits at all well is a better guess than a built-in.
      const ownClose = (top?.fit ?? 0) >= OWN_CLOSE;
      if (b.fit >= bt.run && b.fit - bOther >= bt.margin && !ownClose)
        return { kind: 'run', card: b.card, fit: b.fit, exact: false, rest: text };
    }
    const candidates = [
      ...own.filter((c) => c.fit >= t.candidate),
      ...builtin.filter((c) => c.fit >= BUILTIN_MATCH.candidate),
    ]
      .sort(
        (x, y) =>
          y.fit - x.fit ||
          (x.card.scope === 'builtin' ? 1 : 0) - (y.card.scope === 'builtin' ? 1 : 0),
      )
      .slice(0, 3);
    return candidates.length ? { kind: 'ask', candidates } : { kind: 'none' };
  }
}

/**
 * Values in a request that the script would ignore: named in it, passed to no parameter, and in
 * no recorded prompt. A script saved from "add the key cart.promo" whose key is fixed must not
 * answer "add the key cart.shipping" by adding cart.promo again.
 */
export function unusedValues(
  text: string,
  card: ScriptCard,
  params: Record<string, unknown>,
): string[] {
  const quoted: string[] = [];
  const rest = text.replace(QUOTED, (_, e, a, b, c) => {
    quoted.push(e !== undefined ? e.replace(/\\"/g, '"') : (a ?? b ?? c));
    return ' ';
  });
  const named = rawTokens(rest).filter(
    (t) => VALUE_TOKEN.test(t) || NAME_TOKEN.test(t) || /^\.[a-z][\w-]*(?:\.[\w-]+)*$/i.test(t),
  );
  const known = [
    ...valueStrings(params),
    ...card.examples.map((e) => e.prompt.toLowerCase()),
    ...card.params.flatMap((p) => p.values ?? []),
  ];
  return [...new Set([...named, ...quoted])].filter((v) => {
    const low = v.toLowerCase();
    // `v1.2.0` and `1.2.0`, `800px` and `800` are one value.
    const bare = low.replace(/^v(?=\d)|(?<=\d)(?:px|ms|s|kb|mb)$/g, '');
    return !known.some(
      (k) => k.includes(low) || k.includes(bare) || (k.length > 2 && low.includes(k)),
    );
  });
}

/**
 * Route and extract together. A non-exact match that leaves a required parameter unfilled is
 * downgraded to a question: every recorded prompt for that script named a value, so a prompt
 * without one is weaker evidence than its words alone suggest ("release notes guidelines").
 */
export function decide(
  router: Router,
  text: string,
  extract: (
    text: string,
    card: ScriptCard,
  ) => { missing: string[]; params: Record<string, unknown> },
  t: MatchThresholds = DEFAULT_MATCH,
): RouteDecision {
  const d = router.route(text, t);
  if (d.kind !== 'run' || d.exact) return d;
  const found = extract(d.rest, d.card);
  if (d.card.scope !== 'builtin' && found.missing.length === 0 && d.card.examples.length > 0) {
    const values = unusedValues(d.rest, d.card, found.params);
    if (values.length > 0) return { kind: 'fixed', card: d.card, values };
  }
  if (d.fit >= SURE && d.card.scope !== 'builtin') return d;
  if (found.missing.length === 0) return d;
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
