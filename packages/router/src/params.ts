import { STOP_WORDS } from '@reflex/core/words';
import type { ParamCard, ScriptCard } from './card.ts';
import { QUOTED, rawTokens } from './match.ts';

/**
 * Deterministic parameter extraction from a prompt, in order of trust:
 * 1. explicit `--name value`, `--name=value`, `name=value`, `name: value`;
 * 2. an enum option named in the prompt;
 * 3. alignment with a recorded prompt ("tag v2.3.0 and push" fills the slot where v2.3.0 was);
 * 4. a single token of the right shape (a version, a number, a path, a quoted string).
 * Whatever is still missing and required is reported, so the caller can ask (a hole or the
 * user). Nothing is guessed from words that could mean something else.
 */

export interface Extraction {
  params: Record<string, unknown>;
  /** How each value was found, for `--explain` and tests. */
  sources: Record<string, 'explicit' | 'enum' | 'template' | 'shape' | 'quoted' | 'default'>;
  missing: string[];
}

const VERSION = /^v?\d+(\.\d+){1,3}([-+][\w.]+)?$/i;
const NUMBER = /^-?\d+(\.\d+)?(px|ms|s|kb|mb|gb|%)?$/i;
const PATH =
  /^(\.{0,2}\/|~\/|[a-z]:\\)?[\w.-]+([/\\][\w.@-]+)+\/?$|^[\w-]+\.[a-z0-9]{1,5}$|^[a-z_][\w-]*(\.[a-z_][\w-]*)+$/i;
const URL_RE = /^https?:\/\/\S+$/i;

type Shape = 'version' | 'number' | 'path' | 'url' | 'word';

export function shapeOf(v: string): Shape {
  if (URL_RE.test(v)) return 'url';
  if (VERSION.test(v)) return 'version';
  if (NUMBER.test(v)) return 'number';
  if (PATH.test(v)) return 'path';
  return 'word';
}

const camel = (s: string) => s.replace(/[-_]([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());

function coerce(p: ParamCard, v: string): unknown {
  if (p.type === 'number' && NUMBER.test(v)) return Number.parseFloat(v);
  if (p.type === 'boolean') return /^(true|yes|1|on)$/i.test(v);
  if (p.type === 'array') return v.split(',').map((s) => s.trim());
  return v;
}

function fits(p: ParamCard, v: string, example?: unknown): boolean {
  if (p.type === 'number') return NUMBER.test(v);
  if (p.type === 'enum') return (p.values ?? []).includes(v.toLowerCase());
  if (typeof example === 'string' && shapeOf(example) !== 'word') return sameShape(v, example);
  return true;
}

/** `cart.shipping` can be a file or a key, but not a folder: `src/locales` has no dot at its end. */
function sameShape(v: string, example: string): boolean {
  const folder = (s: string) => !/[^/\\]\.[^/\\]*$/.test(s);
  return shapeOf(v) === shapeOf(example) && !(folder(example) && !folder(v));
}

/** Quoted spans ("Release notes for June") count as one token. */
function tokensWithQuotes(text: string): { tokens: string[]; quoted: string[] } {
  const quoted: string[] = [];
  const masked = text.replace(QUOTED, (_, e, a, b, c) => {
    quoted.push(e !== undefined ? e.replace(/\\"/g, '"') : (a ?? b ?? c));
    return ` \u0000${quoted.length - 1} `;
  });
  const tokens = rawTokens(masked).map((t) =>
    t.startsWith('\u0000') ? (quoted[Number(t.slice(1))] ?? t) : t,
  );
  return { tokens, quoted };
}

/** Longest common subsequence pairs between two lowercase token lists. */
function lcsPairs(a: string[], b: string[]): [number, number][] {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < m && j < n; ) {
    if (a[i] === b[j]) {
      out.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/**
 * Fill slots by lining the prompt up with a recorded prompt: the words around the recorded
 * value anchor where the new value is.
 */
function fromTemplate(
  tokens: string[],
  used: Set<number>,
  example: { prompt: string; params: Record<string, unknown> },
  card: ScriptCard,
  out: Extraction,
): void {
  const tpl = tokensWithQuotes(example.prompt).tokens;
  const slotOf = new Map<number, ParamCard>();
  const exact = (a: string, b: string) => a === b;
  const alike = (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase() ||
    (NUMBER.test(a) && NUMBER.test(b) && Number.parseFloat(a) === Number.parseFloat(b));
  const open = new Set(card.params.filter((p) => !(p.name in out.params)));
  // Exact spellings first: "add the key cancel with the text Cancel" holds two values.
  for (const same of [exact, alike]) {
    for (const p of open) {
      const v = example.params[p.name];
      if (typeof v !== 'string' && typeof v !== 'number') continue;
      const vt = rawTokens(String(v));
      for (let i = 0; i + vt.length <= tpl.length; i++) {
        if (!vt.every((t, k) => !slotOf.has(i + k) && same(tpl[i + k]!, t))) continue;
        for (let k = 0; k < vt.length; k++) slotOf.set(i + k, p);
        open.delete(p);
        break;
      }
    }
  }
  if (slotOf.size === 0) return;
  const lower = (xs: string[]) => xs.map((x) => x.toLowerCase());
  const tplAnchors = tpl.map((t, i) => (slotOf.has(i) ? '\u0001' : t.toLowerCase()));
  const pairs = lcsPairs(tplAnchors, lower(tokens)).filter(([i]) => !slotOf.has(i));
  const filled = new Map<ParamCard, string[]>();
  for (const [i, p] of slotOf) {
    // The prompt tokens between the anchors on either side of this slot position.
    const before = pairs.filter(([ti]) => ti < i).at(-1);
    const after = pairs.find(([ti]) => ti > i);
    const lo = before ? before[1] + 1 : 0;
    const hi = after ? after[1] : tokens.length;
    if (hi <= lo) continue;
    if (!before && !after) continue;
    const span: string[] = [];
    for (let j = lo; j < hi; j++) if (!used.has(j)) span.push(tokens[j]!);
    if (span.length === 0) continue;
    if (!filled.has(p)) filled.set(p, []);
    const recorded = example.params[p.name];
    const vt = rawTokens(String(recorded));
    let value: string | undefined;
    if (vt.length > 1) value = span.join(' ');
    else {
      const ok = span.filter((t) => fits(p, t, recorded) && !STOP_WORDS.has(t.toLowerCase()));
      const shaped = typeof recorded === 'string' && shapeOf(recorded) !== 'word';
      // A shaped value (a version, a number) is the one token of that shape; a plain word is
      // the one next to the open end of the slot, or the only word between two anchors.
      // The open-end rule only holds when the slot really is at that end of the template:
      // "rename user to account everywhere" said without "everywhere" has no end anchor.
      const atEnd = ![...Array(tpl.length - i - 1).keys()].some((k) => !slotOf.has(i + 1 + k));
      const atStart = ![...Array(i).keys()].some((k) => !slotOf.has(k));
      const bounded = (before && after) || (!after && atEnd) || (!before && atStart);
      if (shaped) value = ok.length === 1 ? ok[0] : undefined;
      else if (ok.length === 1 && bounded) value = ok[0];
      else if (!after && atEnd) value = ok.at(-1);
      else if (!before && atStart) value = ok[0];
    }
    if (value !== undefined && !filled.get(p)!.includes(value)) filled.get(p)!.push(value);
  }
  // One word of the prompt cannot be two different parameters ("rename this file").
  const taken = new Map<string, number>();
  for (const vals of filled.values()) for (const v of vals) taken.set(v, (taken.get(v) ?? 0) + 1);
  for (const [p, vals] of filled) {
    const v = vals[0]!;
    if ((taken.get(v) ?? 0) > 1) continue;
    if (vals.length !== 1 || !fits(p, v, example.params[p.name])) continue;
    if (STOP_WORDS.has(v.toLowerCase())) continue;
    out.params[p.name] = coerce(p, v);
    out.sources[p.name] = 'template';
    tokens.forEach((t, j) => {
      if (t === v) used.add(j);
    });
  }
}

export function extractParams(text: string, card: ScriptCard): Extraction {
  const out: Extraction = { params: {}, sources: {}, missing: [] };
  const { tokens, quoted } = tokensWithQuotes(text);
  const used = new Set<number>();
  const byName = new Map<string, ParamCard>();
  for (const p of card.params) {
    byName.set(p.name.toLowerCase(), p);
    byName.set(p.name.replace(/([A-Z])/g, '-$1').toLowerCase(), p);
  }

  // 1. explicit
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    let m = /^--?([a-z][\w-]*)(?:=(.*))?$/i.exec(t);
    if (m) {
      const p = byName.get(m[1]!.toLowerCase()) ?? byName.get(camel(m[1]!).toLowerCase());
      if (!p) continue;
      let v = m[2];
      if (v === undefined) {
        const next = tokens[i + 1];
        if (p.type === 'boolean' && (next === undefined || next.startsWith('-'))) v = 'true';
        else if (next !== undefined) {
          v = next;
          used.add(i + 1);
        }
      }
      if (v === undefined) continue;
      used.add(i);
      out.params[p.name] = coerce(p, v);
      out.sources[p.name] = 'explicit';
      continue;
    }
    m = /^([a-z][\w-]*)(?:=|:)(.+)$/i.exec(t);
    const p = m ? byName.get(m[1]!.toLowerCase()) : undefined;
    if (m && p) {
      used.add(i);
      out.params[p.name] = coerce(p, m[2]!);
      out.sources[p.name] = 'explicit';
    }
  }

  // 2. enum options named in the prompt
  for (const p of card.params) {
    if (p.name in out.params || p.type !== 'enum' || !p.values?.length) continue;
    const hits = tokens
      .map((t, i) => [t.toLowerCase(), i] as const)
      .filter(([t, i]) => !used.has(i) && p.values!.includes(t));
    const distinct = new Set(hits.map(([t]) => t));
    if (distinct.size === 1) {
      out.params[p.name] = hits[0]![0];
      out.sources[p.name] = 'enum';
      for (const [, i] of hits) used.add(i);
    }
  }

  // 3. yes/no options named in words: "commit and push", "open a draft", "do not open it"
  const stem = (w: string) => w.toLowerCase().replace(/(?:ing|ed|es|s)$/, '');
  const lower = tokens.map((t) => t.toLowerCase().replace(/[.,!?;:]+$/, ''));
  for (const p of card.params) {
    if (p.name in out.params || p.type !== 'boolean') continue;
    const words = p.name
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .split(/[\s_-]+/)
      .map(stem)
      .filter(Boolean);
    for (let i = 0; i + words.length <= lower.length; i++) {
      if (used.has(i) || !words.every((w, k) => stem(lower[i + k]!) === w)) continue;
      const before = lower.slice(Math.max(0, i - 3), i);
      const negated =
        before.some((w) =>
          ['not', 'no', "don't", 'dont', 'without', 'never', 'skip', 'nor'].includes(w),
        ) || /^(?:no|non)-/.test(lower[i]!);
      out.params[p.name] = !negated;
      out.sources[p.name] = 'enum';
      for (let k = 0; k < words.length; k++) used.add(i + k);
      break;
    }
  }

  // 4. alignment with recorded prompts, most similar first
  for (const ex of card.examples) {
    if (card.params.every((p) => p.name in out.params)) break;
    fromTemplate(tokens, used, ex, card, out);
  }

  // 5. shapes and quotes for what is still missing. A word of the recorded prompts that was no
  // value there ("... to .env.example and to the table in README.md") is not one here either.
  const recorded = new Set(card.examples.flatMap((e) => Object.values(e.params).map(String)));
  const wording = new Set(
    card.examples.flatMap((e) => tokensWithQuotes(e.prompt).tokens).filter((t) => !recorded.has(t)),
  );
  for (const p of card.params) {
    if (p.name in out.params) continue;
    const example = card.examples.map((e) => e.params[p.name]).find((v) => v !== undefined);
    const shape =
      typeof example === 'string' ? shapeOf(example) : p.type === 'number' ? 'number' : 'word';
    if (shape !== 'word') {
      const hits = tokens.filter(
        (t, i) =>
          !used.has(i) &&
          !wording.has(t) &&
          (typeof example === 'string' ? sameShape(t, example) : shapeOf(t) === shape),
      );
      if (new Set(hits).size === 1) {
        out.params[p.name] = coerce(p, hits[0]!);
        out.sources[p.name] = 'shape';
        tokens.forEach((t, j) => {
          if (t === hits[0]) used.add(j);
        });
        continue;
      }
    }
    const unusedQuotes = quoted.filter((q) => !Object.values(out.params).includes(q));
    const stringMissing = card.params.filter(
      (x) => !(x.name in out.params) && (x.type === 'string' || x.type === 'other'),
    );
    if (unusedQuotes.length === 1 && stringMissing.length === 1 && stringMissing[0] === p) {
      out.params[p.name] = unusedQuotes[0];
      out.sources[p.name] = 'quoted';
    }
  }

  for (const p of card.params) {
    if (p.name in out.params) continue;
    if (p.default !== undefined) {
      out.params[p.name] = p.default;
      out.sources[p.name] = 'default';
    } else if (p.required) out.missing.push(p.name);
  }
  return out;
}
