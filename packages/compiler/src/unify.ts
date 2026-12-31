import type { Action, EditHunk, Episode } from '@reflex/core/ir';
import { textOf } from '@reflex/core/journal';
import { sameRequest, words } from './cluster.ts';
import { type EpisodeCassette, episodeCassette, recordedParams } from './compile.ts';
import { actionSkeleton, usefulActions } from './fingerprint.ts';
import {
  applyExtraction,
  buildPlan,
  bumpVersion,
  type JsonEntry,
  learnExtractions,
  ownWords,
  pathPart,
  promptCandidates,
  typedIn,
} from './generalize.ts';
import { replayable } from './normalize.ts';
import type {
  Binding,
  Condition,
  ParamSpec,
  Refusal,
  ScriptPlan,
  StepPlan,
  Template,
  Transform,
} from './plan.ts';
import { describeStep } from './plan.ts';
import { salientTokens } from './prune.ts';
import { synthesize } from './synth.ts';

/**
 * Repeat compilation (ARCHITECTURE.md section 7.1 steps 5 and 6): align the useful actions of
 * several episodes of the same task, anti-unify their arguments, and classify every position
 * that differs by where its values came from in each run: the prompt (param), the date (env),
 * an earlier step's output (derived), a transform of another value, or nothing (judgment).
 * The result is one plan whose holes reproduce every episode; the verifier then checks that
 * claim against each episode separately.
 */

// ---------- alignment ----------

export type Aligned = [number | null, number | null][];

/** Needleman-Wunsch over keys: equal keys match, anything else is a gap. */
export function align(a: string[], b: string[]): Aligned {
  const n = a.length;
  const m = b.length;
  const score: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i++) score[i]![0] = -i;
  for (let j = 0; j <= m; j++) score[0]![j] = -j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const diag = a[i - 1] === b[j - 1] ? score[i - 1]![j - 1]! + 2 : Number.NEGATIVE_INFINITY;
      score[i]![j] = Math.max(diag, score[i - 1]![j]! - 1, score[i]![j - 1]! - 1);
    }
  }
  const out: Aligned = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && score[i]![j] === score[i - 1]![j - 1]! + 2) {
      out.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (i > 0 && (j === 0 || score[i]![j] === score[i - 1]![j]! - 1)) {
      out.push([i - 1, null]);
      i--;
    } else {
      out.push([null, j - 1]);
      j--;
    }
  }
  return out.reverse();
}

// ---------- anti-unification of strings ----------

/** Words (runs of identifier, path and version characters), whitespace runs, single symbols. */
export function tokenize(s: string): string[] {
  return s.match(/\s+|[A-Za-z0-9_.\-/@:+]+|[^\sA-Za-z0-9_.\-/@:+]/g) ?? [];
}

/** Longest common subsequence as matched index pairs. */
function lcs(a: string[], b: string[]): Map<number, number> {
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.set(i++, j++);
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

export interface Hole {
  /** One value per input string, in order; the first is the pivot's. */
  values: string[];
}

/**
 * Least general generalization of several strings at word granularity: the shared words stay,
 * and each stretch where they differ becomes a hole with one value per string.
 */
export function antiUnify(strings: string[]): { holes: Hole[]; same: boolean } {
  if (strings.every((s) => s === strings[0])) return { holes: [], same: true };
  const toks = strings.map(tokenize);
  if (toks.some((t) => t.length > 3000)) return { holes: [{ values: strings }], same: false };
  const pivot = toks[0]!;
  const maps = toks.slice(1).map((t) => lcs(pivot, t));
  const stable = pivot.map((_, i) => maps.every((m) => m.has(i)));
  // Anchors must be stable everywhere and in increasing order in every string.
  const holes: Hole[] = [];
  let i = 0;
  while (i <= pivot.length) {
    const left = i - 1;
    let right = i;
    while (right < pivot.length && !stable[right]) right++;
    const pivotValue = pivot.slice(left + 1, right).join('');
    const others = maps.map((m, k) => {
      const t = toks[k + 1]!;
      const from = left >= 0 ? m.get(left)! + 1 : 0;
      const to = right < pivot.length ? m.get(right)! : t.length;
      return t.slice(from, to).join('');
    });
    if (right > left + 1 || others.some((o) => o !== '')) {
      if ([pivotValue, ...others].some((v) => v !== pivotValue))
        holes.push({ values: [pivotValue, ...others] });
    }
    i = right + 1;
  }
  return { holes, same: false };
}

// ---------- classification ----------

interface Ctx {
  eps: Episode[];
  acts: Action[][];
  /** Index of the action currently being unified. */
  position: number;
  bindings: Binding[];
  values: Map<string, string[]>;
  used: Set<string>;
  slot: { path: string; kind: Action['kind'] };
  /** Positions that only some runs have (their entries for other runs are stand-ins). */
  optional: Set<number>;
}

const SEMVER = /^v?\d+\.\d+\.\d+/;

function localDay(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function inPrompt(value: string, ep: Episode): boolean {
  const text = ep.prompts.join('\n');
  let i = text.indexOf(value);
  while (i !== -1) {
    const before = text[i - 1] ?? ' ';
    const after = text[i + value.length] ?? ' ';
    if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) return true;
    i = text.indexOf(value, i + 1);
  }
  return false;
}

function uniqueName(base: string, used: Set<string>): string {
  let n =
    base
      .replace(/[^A-Za-z0-9]+(.)?/g, (_, c?: string) => (c ? c.toUpperCase() : ''))
      .replace(/^[^a-z]+/, '') || 'value';
  n = n.charAt(0).toLowerCase() + n.slice(1);
  let out = n;
  for (let k = 2; used.has(out); k++) out = `${n}${k}`;
  used.add(out);
  return out;
}

function paramName(value: string, ep: Episode, act: Action, used: Set<string>): string {
  const argvs = ((act.args.commands as { argv: string[] }[] | undefined) ?? []).map((c) => c.argv);
  for (const args of argvs) {
    const i = args.findIndex((w) => w.includes(value));
    const prev = args[i - 1];
    if (i > 0 && prev?.startsWith('--')) return uniqueName(prev.slice(2), used);
    if (i > 0 && prev === '-m') return uniqueName('message', used);
  }
  if (/^(?:patch|minor|major)$/.test(value)) return uniqueName('bump', used);
  const words = ep.prompts.join(' ').split(/[^A-Za-z0-9._/-]+/);
  const k = words.indexOf(value);
  const prev = (words[k - 1] ?? '').toLowerCase();
  const next = (words[k + 1] ?? '').toLowerCase();
  if (k >= 0 && ['since', 'from', 'after'].includes(prev)) return uniqueName('since', used);
  if (
    k >= 0 &&
    /^[a-z]+$/.test(prev) &&
    ![
      'a',
      'an',
      'the',
      'to',
      'for',
      'of',
      'with',
      'and',
      'in',
      'on',
      'at',
      'into',
      'as',
      'add',
      'create',
      'update',
      'upgrade',
      'bump',
    ].includes(prev)
  ) {
    return uniqueName(prev, used);
  }
  // "a Button component" names a component; "to 1.5.0 and add ..." does not name an "and".
  if (
    k >= 0 &&
    /^[a-z]{3,}$/.test(next) &&
    !/^(?:and|the|then|with|from|into|for|but|also|that|this|under|using|before|after|across)$/.test(
      next,
    )
  )
    return uniqueName(`${next}Name`, used);
  if (SEMVER.test(value)) return uniqueName('version', used);
  if (/[/\\]|\.[a-z0-9]{1,5}$/i.test(value))
    return uniqueName(act.kind === 'write' ? 'outputPath' : 'path', used);
  return uniqueName('value', used);
}

function addBinding(ctx: Ctx, b: Omit<Binding, 'id'>, values: string[]): Binding {
  const existing = ctx.bindings.find((x) => {
    const v = ctx.values.get(x.id)!;
    return v.every((y, i) => y === values[i]);
  });
  if (existing) return existing;
  const full: Binding = { ...b, id: `b${ctx.bindings.length + 1}` };
  ctx.bindings.push(full);
  ctx.values.set(full.id, values);
  return full;
}

const TRANSFORMS: Transform[] = [
  'lower',
  'upper',
  'capitalize',
  'bump-patch',
  'bump-minor',
  'bump-major',
];

function applyT(t: Transform, v: string): string {
  if (t === 'lower') return v.toLowerCase();
  if (t === 'upper') return v.toUpperCase();
  if (t === 'capitalize') return v.charAt(0).toUpperCase() + v.slice(1);
  return SEMVER.test(v) ? bumpVersion(v, t.slice(5) as 'patch' | 'minor' | 'major') : `\0${v}`;
}

/**
 * A value found only inside a path the user typed (`docs/guides` and `setup` in "move
 * docs/setup.md to docs/guides/setup.md") follows from that path: asking for both is one
 * question too many, and the two could disagree.
 */
function partsOfPaths(ctx: Ctx): void {
  const typed = ctx.eps.map((e) => new Set(promptCandidates(e.prompts)));
  const params = ctx.bindings.filter((b) => b.kind === 'param');
  for (const b of params) {
    const values = ctx.values.get(b.id)!;
    if (values.every((v, i) => typed[i]!.has(v))) continue;
    for (const whole of params) {
      if (whole === b || whole.kind !== 'param') continue;
      const paths = ctx.values.get(whole.id)!;
      const part = (['folder', 'no-ext', 'route', 'stem'] as const).find((t) =>
        values.every((v, i) => pathPart(t, paths[i]!) === v),
      );
      if (!part) continue;
      b.kind = 'derived';
      b.derived = { of: whole.id, transform: part };
      delete b.param;
      // `path2` was only the second name because the part came first.
      if (whole.name.replace(/\d+$/, '') === b.name) whole.name = b.name;
      break;
    }
  }
}

/** Try to explain one hole's values with a source that holds in every episode. */
function explain(values: string[], ctx: Ctx): Binding | null {
  const { eps, acts, position } = ctx;
  if (values.some((v) => v === '')) return null;
  const pivotAct = acts[0]![position]!;
  // param: typed in each prompt
  if (values.every((v, i) => inPrompt(v, eps[i]!))) {
    const smallVocab = values.every((v) => /^(?:patch|minor|major)$/.test(v));
    const numeric = values.every((v) => /^\d+$/.test(v));
    const param: ParamSpec = smallVocab
      ? {
          type: 'enum',
          options: ['patch', 'minor', 'major'],
          required: false,
          description: 'which part of the version to bump',
        }
      : {
          type: numeric ? 'number' : 'string',
          required: true,
          description: `for example ${values[0]}`,
        };
    return addBinding(
      ctx,
      {
        value: values[0]!,
        kind: 'param',
        name: paramName(values[0]!, eps[0]!, pivotAct, ctx.used),
        param,
      },
      values,
    );
  }
  // env: the date of each run
  if (values.every((v, i) => v === localDay(eps[i]!.startedAt))) {
    return addBinding(
      ctx,
      { value: values[0]!, kind: 'env', name: uniqueName('today', ctx.used), env: 'env.today()' },
      values,
    );
  }
  // transform of a value already found (case variant, next version)
  for (const b of ctx.bindings) {
    const base = ctx.values.get(b.id)!;
    for (const t of TRANSFORMS) {
      if (values.every((v, i) => applyT(t, base[i]!) === v)) {
        return addBinding(
          ctx,
          {
            value: values[0]!,
            kind: 'derived',
            name: uniqueName(
              `${b.name}${t.startsWith('bump') ? 'Next' : t === 'lower' ? 'Lower' : 'Cased'}`,
              ctx.used,
            ),
            derived: { of: b.id, transform: t },
          },
          values,
        );
      }
    }
  }
  // derived: pulled out of an earlier step's output the same way in every run
  for (let q = position - 1; q >= 0; q--) {
    if (ctx.optional.has(q)) continue;
    // An edit's or write's result echoes what was written: not a source of values.
    if (acts[0]![q]!.kind === 'edit' || acts[0]![q]!.kind === 'write') continue;
    const out0 = acts[0]![q]!.result.output;
    if (!out0.includes(values[0]!)) continue;
    const how = learnExtractions(out0, values[0]!).find((h) =>
      values.every((v, i) => applyExtraction(h, acts[i]![q]!.result.output) === v),
    );
    if (how) {
      return addBinding(
        ctx,
        {
          value: values[0]!,
          kind: 'derived',
          name: paramName(values[0]!, eps[0]!, pivotAct, ctx.used),
          derived: { from: acts[0]![q]!.seq, how },
        },
        values,
      );
    }
  }
  return null;
}

/** Explain a hole, narrowing it to a typed value inside a longer word if needed. */
function classify(hole: Hole, ctx: Ctx): boolean {
  if (explain(hole.values, ctx)) return true;
  // `feat/issue-281` vs `feat/issue-938` where the prompts say `issue-281` and `issue-938`.
  const cands = promptCandidates(ctx.eps[0]!.prompts)
    .filter((c) => hole.values[0]!.includes(c))
    .sort((a, b) => b.length - a.length);
  for (const c of cands) {
    const at = hole.values[0]!.indexOf(c);
    const pre = hole.values[0]!.slice(0, at);
    const suf = hole.values[0]!.slice(at + c.length);
    const inner = hole.values.map((v) =>
      v.startsWith(pre) && v.endsWith(suf) && v.length > pre.length + suf.length
        ? v.slice(pre.length, v.length - suf.length)
        : null,
    );
    if (inner.every((v): v is string => v !== null) && explain(inner, ctx)) return true;
  }
  // Trim a shared prefix or suffix at a natural boundary (`v1.4.2` vs `v2.0.7` is `v` plus a
  // version read from package.json), never in the middle of a number or word.
  for (const pre of boundaries(commonAffix(hole.values, false), false)) {
    for (const suf of boundaries(
      commonAffix(
        hole.values.map((v) => v.slice(pre.length)),
        true,
      ),
      true,
    )) {
      if (!pre && !suf) continue;
      const inner = hole.values.map((v) => v.slice(pre.length, v.length - suf.length));
      if (inner.every((v) => v !== '') && explain(inner, ctx)) return true;
    }
  }
  return false;
}

const OUTPUT_MARK = '\u0000output\u0000';

/**
 * New file text that pastes an earlier command's whole output (a report of `git log`, a list
 * from `ls`) is that output plus fixed text around it. Bind the output (trimmed) as a derived
 * value and mark where it sits, so only the text around it is compared across runs.
 */
function spliceOutput(texts: string[], ctx: Ctx): string[] {
  for (let q = ctx.position - 1; q >= 0; q--) {
    if (ctx.optional.has(q)) continue;
    const outs = ctx.acts.map((list) => list[q]!.result.output.trim());
    if (outs.some((o) => o.length < 12) || outs.every((o) => o === outs[0])) continue;
    if (!texts.every((t, i) => t.includes(outs[i]!))) continue;
    addBinding(
      ctx,
      {
        value: outs[0]!,
        kind: 'derived',
        name: uniqueName('output', ctx.used),
        derived: { from: ctx.acts[0]![q]!.seq, how: { type: 'trim' } },
      },
      outs,
    );
    return texts.map((t, i) => t.replace(outs[i]!, OUTPUT_MARK));
  }
  return texts;
}

/** Nothing in the recordings explains these values: Claude chooses or writes them each run. */
function judgment(values: string[], ctx: Ctx): void {
  const prose = /\.(?:md|mdx|txt|rst)$|(?:^|\/)(?:CHANGELOG|README|NOTES)[^/]*$/i.test(
    ctx.slot.path,
  );
  const toks = new Set(values[0]!.match(/[A-Za-z0-9_.-]{4,}/g) ?? []);
  let bestQ = -1;
  let best = 0;
  for (let q = 0; q < ctx.position; q++) {
    if (ctx.optional.has(q)) continue;
    const out = ctx.acts[0]![q]!.result.output;
    const share = [...toks].filter((t) => out.includes(t)).length / Math.max(1, toks.size);
    if (share > best) {
      best = share;
      bestQ = q;
    }
  }
  const name = uniqueName(
    prose ? (/changelog/i.test(ctx.slot.path) ? 'changelogEntry' : 'content') : 'chosenValue',
    ctx.used,
  );
  addBinding(
    ctx,
    {
      value: values[0]!,
      kind: 'judgment',
      name,
      judgment: {
        purpose: `${name} for ${ctx.slot.path || ctx.slot.kind}`,
        inputs: bestQ >= 0 && best >= 0.2 ? [ctx.acts[0]![bestQ]!.seq] : [],
        instructions: `Task: ${ctx.eps[0]!.prompts[0] ?? ''}\nProduce the ${prose ? 'text' : 'value'} for ${ctx.slot.path || 'this step'}. Earlier results looked like:\n${values
          .slice(0, 3)
          .map((v) => (v.length > 600 ? `${v.slice(0, 600)}...` : v))
          .join('\n---\n')}`,
        maxOutputTokens: Math.min(
          2000,
          Math.max(100, Math.ceil(Math.max(...values.map((v) => v.length)) / 2)),
        ),
      },
    },
    values,
  );
}

/** Cut points inside a shared affix: its ends, separators, and letter-digit changes. */
function boundaries(affix: string, suffix: boolean): string[] {
  const out = new Set<string>(['']);
  const isSep = (c: string) => /[^A-Za-z0-9]/.test(c);
  for (let k = 1; k <= affix.length; k++) {
    const piece = suffix ? affix.slice(affix.length - k) : affix.slice(0, k);
    const edge = suffix ? affix[affix.length - k]! : affix[k - 1]!;
    const next = suffix ? affix[affix.length - k - 1] : affix[k];
    if (
      isSep(edge) ||
      k === affix.length ||
      (next !== undefined && /[A-Za-z]/.test(edge) !== /[A-Za-z]/.test(next))
    )
      out.add(piece);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

function commonAffix(values: string[], suffix: boolean): string {
  const vs = suffix ? values.map((v) => [...v].reverse().join('')) : values;
  let n = 0;
  while (vs.every((v) => n < v.length && v[n] === vs[0]![n])) n++;
  const affix = vs[0]!.slice(0, n);
  return suffix ? [...affix].reverse().join('') : affix;
}

function slots(a: Action): { path: string; texts: string[] } {
  switch (a.kind) {
    case 'shell':
      return { path: '', texts: [String(a.args.command ?? '')] };
    case 'read':
      return { path: String(a.args.path ?? ''), texts: [String(a.args.path ?? '')] };
    case 'write':
      return {
        path: String(a.args.path ?? ''),
        texts: [String(a.args.path ?? ''), textOf(a.args.content)],
      };
    case 'edit': {
      const entry = a.args.entry as JsonEntry | undefined;
      if (entry)
        return {
          path: String(a.args.path ?? ''),
          texts: [String(a.args.path ?? ''), entry.key, entry.value],
        };
      const hunks = (a.args.hunks as EditHunk[] | undefined) ?? [];
      return {
        path: String(a.args.path ?? ''),
        texts: [String(a.args.path ?? ''), ...hunks.flatMap((h) => [h.old, h.new])],
      };
    }
    default:
      return { path: '', texts: [] };
  }
}

// ---------- branch inference ----------

/** `gitPull` for `git pull --ff-only`: a readable, unused variable name for a step's result. */
function varFor(command: string, seq: number, plan: ScriptPlan): string {
  const words = command
    .split(/\s+/)
    .filter((w) => /^[a-z][a-z0-9-]*$/i.test(w))
    .slice(0, 2);
  const base =
    words
      .map((w, i) =>
        i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
      )
      .join('')
      .replace(/-./g, (m) => m.charAt(1).toUpperCase()) || `step${seq}`;
  const taken = new Set([
    ...plan.bindings.map((b) => b.name),
    ...plan.steps.flatMap((x) => ('outputVar' in x && x.outputVar ? [x.outputVar] : [])),
  ]);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  return name;
}

/**
 * A token seen in an earlier step's output in every run that did step `p` and in no run that
 * skipped it (for example `package.json` in `git pull` output before `npm install`).
 */
function findCondition(
  p: number,
  present: boolean[][],
  acts: Action[][],
  optional: Set<number>,
  eps: Episode[],
): Condition | null {
  // The deciding look often did not feed any later step, so pruning dropped it as
  // exploration; search every earlier read, kept or not.
  const boundary = (i: number): number => {
    if (present[i]![p]) return acts[i]![p]!.seq;
    for (let q = p + 1; q < acts[i]!.length; q++) if (present[i]![q]) return acts[i]![q]!.seq;
    return Number.POSITIVE_INFINITY;
  };
  const keyOf = (a: Action) => actionSkeleton(a).join(' | ');
  const looks = (a: Action) =>
    !a.failed &&
    (a.kind === 'read' ||
      (a.kind === 'shell' && (a.effect === 'read' || a.effect === 'pure')) ||
      a.pruned === null);
  const withRuns = present.map((row, i) => (row[p] ? i : -1)).filter((i) => i >= 0);
  const without = present.map((row, i) => (row[p] ? -1 : i)).filter((i) => i >= 0);
  const pivotCands = eps[0]!.actions.filter((a) => a.seq < boundary(0) && looks(a)).reverse();
  for (const cand of pivotCands) {
    const pos = acts[0]!.findIndex((a) => a.seq === cand.seq);
    if (pos >= 0 && optional.has(pos)) continue;
    const key = keyOf(cand);
    const outputs = eps.map((ep, i) => {
      const b = boundary(i);
      return [...ep.actions].reverse().find((a) => a.seq < b && keyOf(a) === key && looks(a))
        ?.result.output;
    });
    if (outputs.some((o) => o === undefined)) continue;
    const sets = withRuns.map((i) => salientTokens(outputs[i]!));
    let shared = [...sets[0]!].filter((t) => sets.every((x) => x.has(t)));
    shared = shared.filter((t) => without.every((i) => !outputs[i]!.includes(t)));
    if (shared.length) {
      const best = shared.find((t) => /[./]/.test(t)) ?? shared[0]!;
      return { kind: 'output-includes', seq: cand.seq, token: best };
    }
  }
  return null;
}

// ---------- compile ----------

export interface ClusterEpisode {
  episode: Episode;
  /** The value of every binding in this run, by binding id. */
  values: Record<string, string>;
  params: Record<string, unknown>;
  cassette: EpisodeCassette;
  literalSource: string;
  /**
   * `outcome`: the script follows another run's steps; this run must reach the same result
   * (files, commits, tags, external effects), not take the same steps.
   */
  compare?: 'outcome';
}

/**
 * Parameter values of one recorded run under the plan's current names. Call again after the
 * naming step renames parameters, or the verifier gets the old names (an eval bug: correct
 * scripts were rejected because every run's parameters arrived as undefined).
 */
export function caseParams(
  plan: ScriptPlan,
  values: Record<string, string>,
): Record<string, unknown> {
  return recordedParams({
    ...plan,
    bindings: plan.bindings.map((b) => ({ ...b, value: values[b.id] ?? b.value })),
  });
}

/** Re-key every run's parameters after names changed. */
export function refreshCaseParams(result: { plan: ScriptPlan; episodes: ClusterEpisode[] }): void {
  for (const e of result.episodes) e.params = caseParams(result.plan, e.values);
}

/** One way to compile a cluster: a plan, its source, and every run as a case to check. */
export interface ClusterCandidate {
  plan: ScriptPlan;
  source: string;
  episodes: ClusterEpisode[];
}

export type ClusterResult =
  | {
      ok: true;
      plan: ScriptPlan;
      source: string;
      episodes: ClusterEpisode[];
      excluded: Episode[];
      notes: string[];
      /**
       * Other runs to build from when the runs took different steps and the first choice does
       * not reproduce every run. The caller verifies them in order and keeps the first that does.
       */
      alternatives?: ClusterCandidate[];
      /**
       * Differences between the runs that nothing explains and that could not go into the script
       * either (all of a `sed` command): the script holds what the newest run had there.
       */
      unplaced?: number;
    }
  | Refusal;

export interface ClusterCompileOptions {
  name?: string;
  description?: string;
}

const NAME_SKIP = new Set(
  'a an the to and or of for in on at with from by into it its this that my your please can you could would also then now just and'.split(
    ' ',
  ),
);

/** A script name from the words every run's prompt shares ("tag ... and push" from all of them). */
function commonName(eps: Episode[], ctx: Ctx): string | null {
  const values = new Set([...ctx.values.values()].flat().map((v) => v.toLowerCase()));
  const words = (ep: Episode) =>
    (ep.prompts[0] ?? '')
      .toLowerCase()
      .replace(/(^|\s)--?[\w-]+(=\S*)?/g, ' ') // flags like --no-git-tag-version are not words
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !NAME_SKIP.has(w) && !values.has(w) && !/\d/.test(w));
  const rest = eps.slice(1).map((e) => new Set(words(e)));
  const shared = [...new Set(words(eps[0]!))].filter((w) => rest.every((r) => r.has(w)));
  return shared.length ? shared.slice(0, 4).join('-').slice(0, 48) : null;
}

const keysOf = (ep: Episode) => usefulActions(ep).map((a) => actionSkeleton(a).join(' | '));

export function compileCluster(
  recorded: Episode[],
  opts: ClusterCompileOptions = {},
): ClusterResult {
  const aligned = compileAligned(recorded, opts);
  const holes = (r: ClusterResult) =>
    r.ok
      ? r.plan.bindings.filter((b) => b.kind === 'judgment').length + (r.unplaced ?? 0)
      : Number.POSITIVE_INFINITY;
  if (holes(aligned) === 0) return aligned;
  // Runs that took the same steps can still anchor their edits differently (`"retries": 3` in
  // one run, `"timeoutMs"` in the other), which alignment reads as fresh writing. Build from
  // each run on its own as well; the verifier decides which, if any, reproduces every run.
  // When every run had the very same request yet wrote different things (a different bug fixed
  // each time), nothing in the request explains the difference: that is judgment, not a script.
  const sorted = recorded.map(replayable).sort((a, b) => b.startedAt - a.startedAt);
  const asked = new Set(sorted.map((e) => e.prompts.join('\n').trim()));
  const each = sorted.length >= 2 && asked.size > 1 ? fromRepresentatives(sorted, opts) : null;
  return each && holes(each) < holes(aligned) ? each : aligned;
}

function compileAligned(recorded: Episode[], opts: ClusterCompileOptions): ClusterResult {
  const episodes = recorded.map(replayable);
  if (episodes.length < 2)
    return { ok: false, reason: 'A repeat needs at least two recorded runs.', cause: 'one-run' };
  for (const ep of episodes) {
    const r = buildPlan(ep);
    if (!r.ok) return r;
  }
  // Runs that took the same steps (after alignment) compile together; the rest wait for
  // branch inference. The most recent run is the pivot: its commands are the freshest.
  const sorted = [...episodes].sort((a, b) => b.startedAt - a.startedAt);
  const groups = new Map<string, Episode[]>();
  for (const ep of sorted) {
    const k = JSON.stringify(keysOf(ep));
    groups.set(k, [...(groups.get(k) ?? []), ep]);
  }
  // Branch inference: when every run's steps are a subsequence of the longest run's, the
  // extra steps are optional and run under a condition found in earlier output (F5.3).
  const longest = [...sorted].sort(
    (a, b) => keysOf(b).length - keysOf(a).length || b.startedAt - a.startedAt,
  )[0]!;
  const pivotKeys = keysOf(longest);
  const maps =
    groups.size > 1
      ? sorted.map((ep) => {
          const al = align(pivotKeys, keysOf(ep));
          if (al.some(([x]) => x === null)) return null;
          const m: (number | null)[] = pivotKeys.map(() => null);
          for (const [x, y] of al) if (x !== null && y !== null) m[x] = y;
          return m;
        })
      : [];
  const branchable = maps.length > 0 && maps.every((m) => m !== null);

  let eps: Episode[];
  let acts: Action[][];
  let present: boolean[][] = [];
  let excluded: Episode[] = [];
  if (branchable) {
    eps = [longest, ...sorted.filter((e) => e !== longest)];
    const pivotActs = usefulActions(longest);
    const order = eps.map((e) => sorted.indexOf(e));
    present = order.map((k) => (maps[k] as (number | null)[]).map((v) => v !== null));
    acts = order.map((k, i) => {
      const own = usefulActions(eps[i]!);
      return (maps[k] as (number | null)[]).map((v, p) => (v === null ? pivotActs[p]! : own[v]!));
    });
  } else {
    const group = [...groups.values()].sort((a, b) => b.length - a.length)[0]!;
    excluded = sorted.filter((e) => !group.includes(e));
    if (group.length < 2) {
      // Real Claude Code runs of one request often take different steps. Build from each run on
      // its own, and check every candidate against every run's values (the verifier decides).
      const rep = fromRepresentatives(sorted, opts);
      if (rep) return rep;
      const a = keysOf(sorted[0]!);
      const b = keysOf(sorted[1]!);
      const diff = align(a, b).find(([x, y]) => x === null || y === null);
      const only = diff
        ? diff[0] !== null
          ? usefulActions(sorted[0]!)[diff[0]]
          : usefulActions(sorted[1]!)[diff[1]!]
        : undefined;
      return {
        ok: false,
        reason: 'These runs did different steps.',
        cause: 'different-steps',
        ...(only ? { step: `${describeStep(only)} (only some of the runs did this)` } : {}),
      };
    }
    eps = group;
    acts = eps.map(usefulActions);
    present = eps.map(() => acts[0]!.map(() => true));
  }
  const optional = new Set(acts[0]!.map((_, p) => p).filter((p) => present.some((row) => !row[p])));

  const ctx: Ctx = {
    eps,
    acts,
    position: 0,
    bindings: [],
    values: new Map(),
    used: new Set(),
    slot: { path: '', kind: 'other' },
    optional,
  };
  for (let p = 0; p < acts[0]!.length; p++) {
    ctx.position = p;
    const perEp = acts.map((list) => slots(list[p]!));
    ctx.slot = { path: perEp[0]!.path, kind: acts[0]![p]!.kind };
    for (let s = 0; s < perEp[0]!.texts.length; s++) {
      const texts = perEp.map((x) => x.texts[s] ?? '');
      const written =
        (ctx.slot.kind === 'write' && s === 1) ||
        (ctx.slot.kind === 'edit' && s > 0 && s % 2 === 0);
      // An edit that only adds after its anchor: the anchor was handled with the old text, so
      // only the added part can hold new values.
      const before =
        ctx.slot.kind === 'edit' && s > 0 && s % 2 === 0
          ? perEp.map((x) => x.texts[s - 1] ?? '')
          : null;
      const added =
        before && texts.every((t, i) => t.startsWith(before[i]!) && t.length > before[i]!.length)
          ? texts.map((t, i) => t.slice(before[i]!.length))
          : null;
      const { holes } = antiUnify(written ? spliceOutput(added ?? texts, ctx) : texts);
      let unexplained = holes.filter((h) => !classify(h, ctx));
      // The anchor of an edit is often a whole line found by position (the last line of a file,
      // the last row of a table), which changes every run: try the line as one value.
      const lines = texts.map((t) => t.replace(/\n$/, ''));
      if (
        unexplained.length > 0 &&
        ctx.slot.kind === 'edit' &&
        s % 2 === 1 &&
        lines.every((l) => l !== '' && !l.includes('\n')) &&
        explain(lines, ctx)
      )
        unexplained = [];
      if (unexplained.length === 0) continue;
      const isContent = s > 0 && (ctx.slot.kind === 'write' || ctx.slot.kind === 'edit');
      if (!isContent) {
        for (const h of unexplained) judgment(h.values, ctx);
        continue;
      }
      // Free text that changed in ways nothing explains is written fresh as one piece: for an
      // edit that inserted text after an anchor, just the inserted part.
      const old =
        ctx.slot.kind === 'edit' && s % 2 === 0 ? perEp.map((x) => x.texts[s - 1] ?? '') : null;
      const inserted =
        old && texts.every((t, i) => t.startsWith(old[i]!) && t.length > old[i]!.length)
          ? texts.map((t, i) => t.slice(old[i]!.length))
          : null;
      judgment(inserted ?? texts, ctx);
    }
  }

  partsOfPaths(ctx);

  // Values the user typed the same way every time are still parameters (with that default).
  const pivotPlan = buildPlan(eps[0]!);
  if (pivotPlan.ok) {
    for (const b of pivotPlan.plan.bindings) {
      if (ctx.bindings.some((x) => x.value === b.value)) continue;
      if (b.kind === 'env' && eps.every((e) => localDay(e.startedAt) === b.value)) {
        addBinding(
          ctx,
          { ...b, name: uniqueName(b.name, ctx.used) },
          eps.map(() => b.value),
        );
      }
      if (b.kind === 'param' && eps.every((e) => inPrompt(b.value, e))) {
        addBinding(
          ctx,
          { ...b, name: uniqueName(b.name, ctx.used), param: { ...b.param!, required: false } },
          eps.map(() => b.value),
        );
      }
      if (b.kind === 'derived' && b.derived && 'from' in b.derived) {
        const from = b.derived.from;
        const q = acts[0]!.findIndex((a) => a.seq === from);
        const how = b.derived.how;
        if (
          q >= 0 &&
          acts.every((list) => applyExtraction(how, list[q]!.result.output) === b.value)
        ) {
          addBinding(
            ctx,
            { ...b, name: uniqueName(b.name, ctx.used) },
            eps.map(() => b.value),
          );
        }
      }
    }
  }

  const planOpts: Parameters<typeof buildPlan>[1] = { bindings: ctx.bindings };
  const common = commonName(eps, ctx);
  if (opts.name) planOpts.name = opts.name;
  else if (common) planOpts.name = common;
  if (opts.description) planOpts.description = opts.description;
  const merged = buildPlan(eps[0]!, planOpts);
  if (!merged.ok) return merged;
  const plan = merged.plan;
  const judges: { question: string; answers: boolean[] }[] = [];
  if (optional.size > 0) {
    const pivotActs = acts[0]!;
    let prevKey = '';
    let prevWhen: StepPlan['when'];
    for (const p of [...optional].sort((a, b) => a - b)) {
      const key = present.map((row) => (row[p] ? 1 : 0)).join('');
      let when = key === prevKey ? prevWhen : undefined;
      if (!when) {
        when = findCondition(p, present, acts, optional, eps) ?? undefined;
        if (!when) {
          const step = plan.steps.find((s) => s.seq === pivotActs[p]!.seq);
          const question = `Should this run do: ${step && 'name' in step ? step.name : 'the next step'}?`;
          when = { kind: 'judge', question, inputs: [] };
          judges.push({ question, answers: present.map((row) => row[p]!) });
        }
      }
      prevKey = key;
      prevWhen = when;
      const step = plan.steps.find((s) => s.seq === pivotActs[p]!.seq);
      if (step) step.when = when;
      if (when.kind === 'output-includes') {
        const src = plan.steps.find((s) => s.seq === when!.seq);
        if (src?.kind === 'sh' && !src.outputVar)
          src.outputVar = varFor(src.command, src.seq, plan);
        if (!src) {
          const a = eps[0]!.actions.find((x) => x.seq === when!.seq)!;
          const idx = plan.steps.findIndex((s) => s.seq > a.seq);
          const read: StepPlan =
            a.kind === 'read'
              ? {
                  kind: 'read',
                  seq: a.seq,
                  path: String(a.args.path),
                  outputVar: `step${a.seq}Text`,
                }
              : {
                  kind: 'sh',
                  seq: a.seq,
                  name: `run ${String(a.args.command ?? '')
                    .split(' ')
                    .slice(0, 2)
                    .join(' ')}`,
                  command: String(a.args.command ?? ''),
                  shell: a.args.shell === 'powershell' ? 'powershell' : 'bash',
                  template: [{ lit: String(a.args.command ?? '') }],
                  external: a.effect === 'external' || a.effect === 'unknown',
                  outputVar: varFor(String(a.args.command ?? ''), a.seq, plan),
                };
          plan.steps.splice(idx === -1 ? plan.steps.length : idx, 0, read);
        }
      }
    }
  }
  const judgments = plan.bindings.filter((b) => b.kind === 'judgment').length;
  const steps = plan.steps.filter((s) => s.kind !== 'read').length;
  if (judgments > 0 && judgments * 2 > steps) {
    return {
      ok: false,
      reason:
        'These runs differ mostly in text that had to be written fresh; a script would not save much.',
      cause: 'judgment',
      step: `the ${plan.bindings.find((b) => b.kind === 'judgment')!.judgment!.purpose}`,
    };
  }

  const unplaced = ctx.bindings.filter(
    (b) => b.kind === 'judgment' && !plan.bindings.some((x) => x.id === b.id),
  ).length;

  const out: ClusterEpisode[] = eps.map((ep, i) => {
    const per: ScriptPlan = {
      ...plan,
      bindings: plan.bindings.map((b) => ({ ...b, value: ctx.values.get(b.id)?.[i] ?? b.value })),
    };
    const lit = buildPlan(ep, { literal: true, name: plan.name });
    const cassette = episodeCassette(ep, per);
    for (const j of judges)
      cassette.holes.push({
        name: j.question,
        answer: { answer: j.answers[i]!, reason: 'as recorded' },
      });
    return {
      episode: ep,
      values: Object.fromEntries(per.bindings.map((b) => [b.id, b.value])),
      params: recordedParams(per),
      cassette,
      literalSource: lit.ok ? synthesize(lit.plan) : '',
    };
  });
  const branched = optional.size;
  const notes = excluded.length
    ? [
        `${excluded.length} run(s) took different steps and were left out: ${excluded.map((e) => e.id).join(', ')}`,
      ]
    : [];
  if (branched)
    notes.push(
      `${branched} step(s) ran in only some runs; they run when ${plan.steps.filter((x) => x.when?.kind === 'output-includes').length ? 'an earlier output shows they are needed' : 'Claude judges they are needed'}`,
    );
  return { ok: true, plan, source: synthesize(plan), episodes: out, excluded, notes, unplaced };
}

/**
 * A parameter value as the other run typed it: the word that holds the value in one prompt,
 * mapped to the same word of the other ("data/a.txt" to "data/b.txt", or the "1.2.1" inside
 * "## 1.2.1" to the "1.3.0" inside "## 1.3.0"). Null when the prompts do not line up.
 */
export function promptValueFor(value: string, from: string, to: string): string | null {
  const x = words(from.trim());
  const y = words(to.trim());
  if (x.length !== y.length) return null;
  const unquote = (w: string) => w.replace(/^["'`]|["'`]$/g, '');
  for (let k = 0; k < x.length; k++) {
    if (x[k] === y[k]) continue;
    const xs = unquote(x[k]!);
    const ys = unquote(y[k]!);
    const p = xs.indexOf(value);
    if (p === -1) continue;
    const pre = xs.slice(0, p);
    const suf = xs.slice(p + value.length);
    if (ys.length > pre.length + suf.length && ys.startsWith(pre) && ys.endsWith(suf))
      return ys.slice(pre.length, ys.length - suf.length);
  }
  return to.includes(value) ? value : null;
}

/**
 * The typed values that differ between two prompts of one request, word by word. A word that
 * differs only in its middle gives that middle, cut at separators ("<n>_add_email.sql" against
 * "<n>_add_title.sql" gives "email"); dots between digits are not separators, so "v0.1.0"
 * against "v0.2.0" stays whole, and a path is always taken whole.
 */
export function varyingValues(from: string, to: string): string[] {
  const x = words(from.trim());
  const y = words(to.trim());
  if (x.length !== y.length) return [];
  const unquote = (w: string) => w.replace(/^["'`]|["'`]$/g, '');
  const sep = (w: string, i: number) =>
    /[^A-Za-z0-9.]/.test(w[i] ?? '') ||
    (w[i] === '.' && !(/[0-9]/.test(w[i - 1] ?? '') && /[0-9]/.test(w[i + 1] ?? '')));
  const out = new Set<string>();
  for (let k = 0; k < x.length; k++) {
    if (x[k] === y[k]) continue;
    const a = unquote(x[k]!);
    const b = unquote(y[k]!);
    // A path is a value whole ("data/regions.txt"); scripts take the path, not its stem.
    if (a.includes('/') && b.includes('/')) {
      out.add(a);
      continue;
    }
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    while (pre > 0 && !sep(a, pre - 1)) pre--;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a.at(-1 - suf) === b.at(-1 - suf)) suf++;
    while (suf > 0 && !sep(a, a.length - suf)) suf--;
    const core = a.slice(pre, a.length - suf);
    if (core.length >= 2) out.add(core);
  }
  return [...out];
}

/** Characters of written text that no parameter or earlier output explains (lower is better). */
function literalWeight(plan: ScriptPlan): number {
  const lit = (t: Template) =>
    t.some((p) => 'ref' in p) ? 0 : t.reduce((a, p) => a + ('lit' in p ? p.lit.length : 0), 0);
  let w = 0;
  for (const s of plan.steps) {
    if (s.kind === 'write') w += lit(s.content);
    if (s.kind === 'edit') for (const h of s.hunks) w += lit(h.new);
  }
  return w;
}

function fromRepresentatives(sorted: Episode[], opts: ClusterCompileOptions): ClusterResult | null {
  const prompt = (e: Episode) => e.prompts.join('\n');
  // Only for one request typed with different values; other differences stay refused.
  if (!sorted.every((e) => sameRequest(prompt(e), prompt(sorted[0]!)))) return null;
  // Every run is checked by replaying its own steps; one that cannot be replayed (it used an MCP
  // tool) cannot be checked.
  if (!sorted.every((e) => buildPlan(e, { literal: true }).ok)) return null;
  const candidates: (ClusterCandidate & { weight: number; from: Episode })[] = [];
  const own = ownWords(sorted);
  for (const rep of sorted) {
    // A value typed the same in every run ("acme-cli", "docs/install.md") is part of the task,
    // not a parameter; making it one also left reads on the literal and edits on the param.
    const others = sorted.filter((e) => e !== rep);
    const fixed = promptCandidates(rep.prompts).filter((c) =>
      others.every((e) => promptValueFor(c, prompt(rep), prompt(e)) === c),
    );
    const built = buildPlan(rep, {
      ...(opts.name ? { name: opts.name } : {}),
      ...(opts.description ? { description: opts.description } : {}),
      ...(others.length ? { fixed } : {}),
      vary: [...new Set(others.flatMap((e) => varyingValues(prompt(rep), prompt(e))))],
      state: [...new Set(others.flatMap((e) => varyingValues(prompt(e), prompt(rep))))].filter(
        (v) => !typedIn(rep.prompts, v),
      ),
      own,
    });
    if (!built.ok) continue;
    const plan = built.plan;
    let mapped = true;
    const cases: ClusterEpisode[] = sorted.map((ep) => {
      const values: Record<string, string> = {};
      for (const b of plan.bindings) {
        if (ep === rep) values[b.id] = b.value;
        else if (b.kind === 'param') {
          const v = promptValueFor(b.value, prompt(rep), prompt(ep));
          if (v === null) mapped = false;
          values[b.id] = v ?? b.value;
        } else if (b.kind === 'env' && b.value === localDay(rep.startedAt))
          values[b.id] = localDay(ep.startedAt);
        else values[b.id] = b.value;
      }
      const lit = buildPlan(ep, { literal: true, name: plan.name });
      return {
        episode: ep,
        values,
        params: caseParams(plan, values),
        cassette: episodeCassette(ep, plan),
        literalSource: lit.ok ? synthesize(lit.plan) : '',
        ...(ep === rep ? {} : { compare: 'outcome' as const }),
      };
    });
    if (!mapped) continue;
    // Its own run first: the verifier reports it first.
    cases.sort((a, b) => (a.episode === rep ? -1 : b.episode === rep ? 1 : 0));
    candidates.push({
      plan,
      source: synthesize(plan),
      episodes: cases,
      weight: literalWeight(plan),
      from: rep,
    });
  }
  if (!candidates.length) return null;
  // Prefer the run whose written text is most explained by parameters and output (a `sort -u`
  // over a file rewritten by hand); then the most recent run.
  candidates.sort((a, b) => a.weight - b.weight || b.from.startedAt - a.from.startedAt);
  const [best, ...rest] = candidates;
  return {
    ok: true,
    plan: best!.plan,
    source: best!.source,
    episodes: best!.episodes,
    excluded: [],
    notes: [
      `The ${sorted.length} runs took different steps; the script follows one of them and is checked against every run's values.`,
    ],
    alternatives: rest.map(({ plan, source, episodes }) => ({ plan, source, episodes })),
  };
}
