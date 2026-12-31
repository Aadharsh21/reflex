import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { allCommands, argv, listEnds, parseBash, quoteArg, tryParseBash } from '@reflex/core/bash';
import { EFFECT_ORDER, type EffectClass } from '@reflex/core/effects';
import { type CodePlace, codePlaces, inlineCode } from '@reflex/core/inline-code';
import type { Action, EditHunk, Episode } from '@reflex/core/ir';
import { textOf } from '@reflex/core/journal';
import {
  canonicalPowerShell,
  classifyScript,
  type PsWord,
  parsePowerShell,
  quotePs,
} from '@reflex/core/powershell';
import { awkWords, sedPlaces, sedWords } from '@reflex/core/sed';
import {
  learnLines,
  learnNext,
  learnSorted,
  listLines,
  nextNumber,
  numberedName,
  sortLines,
} from './next.ts';
import type {
  Binding,
  Extraction,
  GrepStep,
  Part,
  PathPart,
  Refusal,
  ScriptPlan,
  StepPlan,
  Template,
  Transform,
} from './plan.ts';
import { describeStep, lit } from './plan.ts';
import { salientTokens } from './prune.ts';

/**
 * Single-episode generalization (ARCHITECTURE.md section 7.1 step 8): literal-to-source
 * substitution, greedy and longest match first. Literals found in the prompt become
 * parameters, dates become env values, values visible in an earlier step's output become
 * derived values with a learned extraction, and prose written from earlier output becomes an
 * AI hole. Everything else stays literal.
 */

const COMMON = new Set(
  `a an the and or but to of in on at for with from by into onto as is are be been it its this that these those my your our their me you we us them i
please can could would should will just then now also do does did make run get set use add update change create remove delete write read show list
new old file files folder dir directory repo repository project code test tests version versions branch commit commits tag tags release script
all any some each every one two first last next previous same other more less few many much very really quick quickly again here there
what when where which who why how if else not no yes ok okay thanks thank`.split(/\s+/),
);

/** Files every project of a kind has; naming one in a prompt does not make it a parameter. */
const WELL_KNOWN_FILES = new Set(
  'package.json package-lock.json pnpm-lock.yaml yarn.lock tsconfig.json README.md CHANGELOG.md LICENSE Cargo.toml go.mod pyproject.toml requirements.txt Gemfile Makefile Dockerfile .gitignore .env.example'.split(
    ' ',
  ),
);

const SEMVER = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PROSE_FILE =
  /(?:\.(?:md|mdx|txt|rst|adoc)|(?:^|\/)(?:CHANGELOG|README|NOTES|HISTORY|RELEASE[_-]?NOTES)[^/]*)$/i;

/** `api.js`, `users.test.ts`; not `1.4.0` or `0002_add_email.sql`, whose numbers may move on. */
const FILE_NAME = /^[A-Za-z_][A-Za-z_.-]*\.[A-Za-z][A-Za-z0-9]{0,4}$/;

function isSpecific(tok: string): boolean {
  return /[0-9A-Z./_@:-]/.test(tok) && tok.length >= 2;
}

/** Literal values a user typed that could be parameters. */
export function promptCandidates(prompts: string[]): string[] {
  const text = prompts.join('\n');
  const out = new Set<string>();
  for (const m of text.matchAll(/"([^"\n]{2,200})"|'([^'\n]{2,200})'|`([^`\n]{2,200})`/g)) {
    out.add((m[1] ?? m[2] ?? m[3])!);
  }
  for (const m of text.matchAll(/[A-Za-z0-9_][A-Za-z0-9._/@:+-]*[A-Za-z0-9_]|[0-9]/g)) {
    const t = m[0];
    // `--no-git-tag-version` typed in a prompt is a flag, not a value.
    if (text[(m.index ?? 0) - 1] === '-') continue;
    if (!COMMON.has(t.toLowerCase())) out.add(t);
  }
  return [...out];
}

function boundaryOk(text: string, start: number, value: string, loose = false): boolean {
  // A letter right after a backslash is an escape (`\bname\b`, `\nname`), not part of the word.
  const escaped = start >= 2 && text[start - 2] === '\\' && /[A-Za-z]/.test(text[start - 1]!);
  const cut = (ch: string) => (loose && /[_-]/.test(ch) ? '' : ch);
  const before = escaped ? '' : cut(text[start - 1] ?? '');
  const after = cut(text[start + value.length] ?? '');
  const first = value[0] ?? '';
  const last = value[value.length - 1] ?? '';
  const startBad = /[0-9]/.test(first)
    ? /[0-9.]/.test(before)
    : /[A-Za-z0-9_]/.test(first) && /[A-Za-z0-9_]/.test(before);
  const endBad = /[0-9]/.test(last)
    ? /[0-9]/.test(after) || (after === '.' && /[0-9]/.test(text[start + value.length + 1] ?? ''))
    : /[A-Za-z0-9_]/.test(last) && /[A-Za-z0-9_]/.test(after);
  return !startBad && !endBad;
}

/** Replace binding values inside `text` with references, longest value first. */
export function substitute(
  text: string,
  bindings: Binding[],
  allow: (b: Binding) => boolean = () => true,
): Template {
  const usable = bindings
    .filter((b) => b.value.length > 0 && allow(b))
    .sort((a, b) => b.value.length - a.value.length);
  const taken: { start: number; end: number; ref: string }[] = [];
  for (const b of usable) {
    let from = 0;
    for (;;) {
      const i = text.indexOf(b.value, from);
      if (i === -1) break;
      from = i + 1;
      const end = i + b.value.length;
      if (!boundaryOk(text, i, b.value, b.loose)) continue;
      if (taken.some((t) => i < t.end && end > t.start)) continue;
      taken.push({ start: i, end, ref: b.id });
    }
  }
  taken.sort((a, b) => a.start - b.start);
  const out: Part[] = [];
  let pos = 0;
  for (const t of taken) {
    if (t.start > pos) out.push({ lit: text.slice(pos, t.start) });
    out.push({ ref: t.ref });
    pos = t.end;
  }
  if (pos < text.length) out.push({ lit: text.slice(pos) });
  return out;
}

/** Run an extraction against an output; null when it finds nothing. */
export function applyExtraction(how: Extraction, output: string): string | null {
  switch (how.type) {
    case 'trim':
      return output.trim() || null;
    case 'regex': {
      const m = new RegExp(how.source, 'm').exec(output);
      return m?.[1] ?? null;
    }
    case 'next':
      return nextNumber(how, output);
    case 'lines':
      return listLines(how, output);
    case 'sorted':
      return sortLines(output, how.unique, how.nocase);
    case 'json': {
      try {
        let v: unknown = JSON.parse(output);
        for (const k of how.path) v = (v as Record<string | number, unknown>)?.[k];
        return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
      } catch {
        return null;
      }
    }
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function findJsonPath(
  v: unknown,
  target: string,
  path: (string | number)[] = [],
): (string | number)[] | null {
  if ((typeof v === 'string' || typeof v === 'number') && String(v) === target) return path;
  if (v && typeof v === 'object') {
    for (const [k, child] of Object.entries(v)) {
      const p = findJsonPath(child, target, [...path, Array.isArray(v) ? Number(k) : k]);
      if (p) return p;
    }
  }
  return null;
}

/** The last line of a text, and the last row of its first markdown table. */
const STRUCTURAL = ['([^\\n]+)\\n*(?![\\s\\S])', '^(\\|[^\\n]*)\\n(?!\\|)'];

/** Learn how to pull `value` out of `output`, checked against the recording. */
export function learnExtraction(output: string, value: string): Extraction | null {
  return learnExtractions(output, value)[0] ?? null;
}

/**
 * Every rule found that pulls `value` out of `output`, best first. Runs of one task can differ
 * in which rule holds (the first `route: '...'` or the last), so callers that see several runs
 * try each. With `followedBy`, only places where that text follows the value count.
 */
export function learnExtractions(output: string, value: string, followedBy?: string): Extraction[] {
  if (output.trim() === value) return [{ type: 'trim' }];
  try {
    const path = findJsonPath(JSON.parse(output), value);
    if (path && path.length > 0) return [{ type: 'json', path }];
  } catch {
    // not JSON
  }
  if (!output.includes(value)) return [];
  const out: Extraction[] = [];
  const keep = (source: string) => {
    if (out.some((e) => e.type === 'regex' && e.source === source)) return;
    if (new RegExp(source, 'm').exec(output)?.[1] === value) out.push({ type: 'regex', source });
  };
  // Whole lines found by position, not by what surrounds them: the place to append after
  // changes every run (the last line of a file, the last row of a table).
  for (const source of STRUCTURAL) keep(source);
  // A whole line found by the line after it (the last entry before a closing `];`).
  const own = output.split(/\r?\n/);
  const at = own.indexOf(value);
  const after = own[at + 1]?.trim();
  if (at >= 0 && after && own.filter((l) => l.trim() === after).length === 1)
    keep(`^([^\\n]*)\\r?\\n[ \\t]*${escapeRe(after)}[ \\t]*$`);
  const shape = /^v?\d+(?:\.\d+)*$/.test(value)
    ? value.startsWith('v')
      ? 'v\\d+(?:\\.\\d+)*'
      : '\\d+(?:\\.\\d+)*'
    : '[^\\s"\',;]+';
  // Each place the value appears, by what is to its left: the first match of a short anchor,
  // else the last match (the newest entry of a list).
  for (let idx = output.indexOf(value); idx !== -1; idx = output.indexOf(value, idx + 1)) {
    // Only where the value is followed as it is where it was used (`'health' })`, not `/health'`).
    if (followedBy && !output.startsWith(followedBy, idx + value.length)) continue;
    const lineStart = output.lastIndexOf('\n', idx) + 1;
    const left = output.slice(lineStart, idx);
    for (const n of [12, 6, 24, left.length, 3, 0]) {
      if (n > left.length) continue;
      const ctx = escapeRe(left.slice(left.length - n));
      keep(`${n === left.length && n > 0 ? '^' : ''}${ctx}(${shape})`);
      if (n > 0) keep(`${ctx}(${shape})(?![\\s\\S]*${ctx})`);
    }
  }
  return out;
}

export function bumpVersion(v: string, part: 'patch' | 'minor' | 'major'): string {
  const prefix = v.startsWith('v') ? 'v' : '';
  const [maj, min, pat] = v.replace(/^v/, '').split(/[.-]/).map(Number) as [number, number, number];
  if (part === 'major') return `${prefix}${maj + 1}.0.0`;
  if (part === 'minor') return `${prefix}${maj}.${min + 1}.0`;
  return `${prefix}${maj}.${min}.${pat + 1}`;
}

/** Each part of a path as a JavaScript replacement, used here and written into scripts. */
export const PATH_PARTS: Record<PathPart, RegExp> = {
  folder: /\/[^/]*$/,
  'no-ext': /\.\w+$/,
  route: /^[^/]*\/|\.\w+$/g,
  stem: /^.*\/|\.\w+$/g,
};
const FILE_PATH = /^(?:[\w@.-]+\/)+[\w@.-]*\w\.[A-Za-z]\w*$/;

/** A part of a file path, or null when `v` is not a relative path to a file with an extension. */
export function pathPart(part: PathPart, v: string): string | null {
  return FILE_PATH.test(v) ? v.replace(PATH_PARTS[part], '') : null;
}

function applyTransform(t: Transform, v: string): string {
  switch (t) {
    case 'lower':
      return v.toLowerCase();
    case 'upper':
      return v.toUpperCase();
    case 'capitalize':
      return v.charAt(0).toUpperCase() + v.slice(1);
    case 'folder':
    case 'no-ext':
    case 'route':
    case 'stem':
      return pathPart(t, v) ?? v;
    case 'regex-escape':
      return v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    default:
      return bumpVersion(v, t.slice(5) as 'patch' | 'minor' | 'major');
  }
}

/** True when `value` still stands on its own in `text` once every known value is replaced. */
function leftOver(text: string, value: string, bindings: Binding[]): boolean {
  return substitute(text, bindings).some((p) => {
    if (!('lit' in p)) return false;
    for (let i = p.lit.indexOf(value); i !== -1; i = p.lit.indexOf(value, i + 1))
      if (boundaryOk(p.lit, i, value)) return true;
    return false;
  });
}

/** A search for the value itself (`grep -rn "1\\.4\\.0" .`) finds it only when it is known. */
function searchesFor(a: Action, value: string): boolean {
  const pattern = applyTransform('regex-escape', value);
  return pattern !== value && inputsOf(a).some((t) => t.includes(pattern));
}

/** The key and text an edit added to a JSON file (`addJsonEntry` makes the same change). */
export interface JsonEntry {
  key: string;
  value: string;
}

const entryOf = (a: Action): JsonEntry | undefined =>
  a.kind === 'edit' ? (a.args.entry as JsonEntry | undefined) : undefined;

/** Where each action's text inputs live, for scanning. */
function inputsOf(a: Action): string[] {
  switch (a.kind) {
    case 'shell':
      return [String(a.args.command ?? '')];
    case 'write':
      return [String(a.args.path ?? ''), textOf(a.args.content)];
    case 'edit': {
      const entry = entryOf(a);
      if (entry) return [String(a.args.path ?? ''), entry.key, entry.value];
      return [
        String(a.args.path ?? ''),
        ...((a.args.hunks as EditHunk[] | undefined) ?? []).flatMap((h) => [h.old, h.new]),
      ];
    }
    default:
      return [];
  }
}

/** argv of every command in a shell action, as parsed at normalization (Bash or PowerShell). */
function argvLists(a: Action): string[][] {
  return ((a.args.commands as { argv: string[] }[] | undefined) ?? []).map((c) => c.argv);
}

/** Shell argument values (not command names) per kept shell action. */
function shellArgs(a: Action): Set<string> {
  const out = new Set<string>();
  for (const args of argvLists(a)) {
    args.forEach((w, i) => {
      const sub = i === 1 && !w.startsWith('-');
      if (i > 0 && !sub) out.add(w);
    });
  }
  return out;
}

function nameFromValue(
  value: string,
  a: Action | undefined,
  prompts: string,
  used: Set<string>,
): string {
  const camel = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+([a-z0-9])/g, (_, c: string) => c.toUpperCase())
      .replace(/^[^a-z]+/, '');
  let base = '';
  if (a?.kind === 'shell') {
    for (const args of argvLists(a)) {
      const i = args.indexOf(value);
      const prev = args[i - 1];
      if (i > 0 && prev?.startsWith('--')) base = camel(prev.slice(2));
      else if (i > 0 && prev === '-m') base = 'message';
    }
  }
  if (!base && /^(?:patch|minor|major|prerelease)$/.test(value)) base = 'bump';
  if (!base) {
    const words = prompts.split(/[^A-Za-z0-9._/-]+/);
    const i = words.indexOf(value);
    const prev = (words[i - 1] ?? '').toLowerCase();
    const next = (words[i + 1] ?? '').toLowerCase();
    if (i >= 0 && (prev === 'since' || prev === 'from' || prev === 'after')) base = 'since';
    else if (
      i >= 0 &&
      prev &&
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
      ].includes(prev)
    )
      base = camel(prev);
    else if (i >= 0 && next && /^[a-z]+$/.test(next) && !COMMON.has(next))
      base = `${camel(next)}Name`;
  }
  if (!base && SEMVER.test(value)) base = 'version';
  if (!base && /[/\\]|\.[a-z0-9]{1,5}$/i.test(value))
    base = a?.kind === 'write' ? 'outputPath' : 'path';
  if (!base || /^\d/.test(base)) base = 'value';
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}${n}`;
  used.add(name);
  return name;
}

const SLUG_SKIP = new Set(
  'the a an to and please of for my it its with from in on at into this that these those one like since by as then also just can you could would'.split(
    ' ',
  ),
);

function slug(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => !w.startsWith('-'))
    .map((w) => w.replace(/-+$/g, ''))
    .filter((w) => /[a-z0-9]/.test(w) && !SLUG_SKIP.has(w));
  return [...new Set(words)].slice(0, 4).join('-').replace(/-+/g, '-').slice(0, 48) || 'task';
}

export interface PlanOptions {
  name?: string;
  description?: string;
  /** Keep every literal (no params, no holes): the reference replay the verifier compares to. */
  literal?: boolean;
  /**
   * Use these bindings instead of discovering them from this one episode (repeat compilation
   * found them by comparing several episodes; ADR 0012).
   */
  bindings?: Binding[];
  /** Typed values known to be the same in every run of the task: kept literal, never params. */
  fixed?: string[];
  /**
   * Typed values known to differ between runs ("email" in one run, "title" in the other): they
   * are parameters even when they are plain words.
   */
  vary?: string[];
  /**
   * Values another run of the task asked for (`health` when this run added `version`). Found in
   * this run's steps, they are what that run left in the repo: read from the files (the newest
   * entry), never kept literal.
   */
  state?: string[];
  /**
   * Words every run wrote but some run never read anywhere (`COLUMN` in `ADD COLUMN`), and
   * file names every run wrote: kept literal, never derived from this run's reads.
   */
  own?: string[];
}

/**
 * Words written the same in every run (commands, written files, edits) that at least one run
 * never saw in any output: the agent wrote them itself, so they belong in the script as text,
 * not pulled out of a file only some runs read.
 *
 * A file name written the same in every run is a constant too, even when every run saw it
 * (`cd src && sed ... api.js` after a search that listed it). Its place in a search result
 * depends on what was searched for, so a rule learned from one run fails on the next (ADR 0040).
 */
export function ownWords(episodes: Episode[]): string[] {
  const written = (ep: Episode) =>
    ep.actions
      .filter((a) => !a.failed)
      .flatMap(inputsOf)
      .join('\n');
  const seen = (ep: Episode) =>
    ep.actions
      .filter((a) => !a.failed && a.kind !== 'write' && a.kind !== 'edit')
      .map((a) => a.result.output)
      .join('\n');
  const [first, ...rest] = episodes.map(written);
  if (first === undefined || !rest.length) return [];
  const words = new Set(first.match(/[A-Za-z0-9_][A-Za-z0-9_.-]*/g) ?? []);
  const outputs = episodes.map(seen);
  return [...words].filter(
    (w) =>
      rest.every((t) => new RegExp(`(?<![\\w.-])${escapeRe(w)}(?![\\w-])`).test(t)) &&
      (FILE_NAME.test(w) || outputs.some((o) => !o.includes(w))),
  );
}

export type PlanResult = { ok: true; plan: ScriptPlan; warnings: string[] } | Refusal;

const UNSUPPORTED: Record<string, string> = {
  mcp: 'an MCP tool',
  web: 'a web fetch or search',
  other: 'a tool scripts cannot replay',
};

/** Files looked up at the start commit for one run, at most. */
const START_FILES = 8;

/**
 * The files a run changed without reading them first, as they were when it started. Claude often
 * knows the current version from earlier in the conversation and goes straight to
 * `sed -i 's/1.4.0/1.5.0/' package.json`; nothing it ran shows where 1.4.0 comes from, but the
 * file at the start commit does. They act as reads that happened before the first step.
 */
function startReads(ep: Episode, kept: Action[]): Action[] {
  const head = ep.repo.head;
  if (!head) return [];
  const read = new Set<string>();
  const paths = new Set<string>();
  for (const a of kept) {
    if (a.kind === 'read' && !a.failed) read.add(String(a.args.path ?? ''));
    const named =
      a.kind === 'edit'
        ? [String(a.args.path ?? '')]
        : a.kind === 'shell' && a.effect !== 'read' && a.effect !== 'pure'
          ? argvLists(a).flatMap((args) => args.slice(1))
          : [];
    for (const w of named)
      if (!read.has(w) && /^(?!\/|-|\.\.)[\w.@/-]*\w$/.test(w) && existsSync(join(ep.repo.root, w)))
        paths.add(w);
  }
  return [...paths].slice(0, START_FILES).flatMap((path, i): Action[] => {
    const r = spawnSync('git', ['cat-file', 'blob', `${head}:${path}`], {
      cwd: ep.repo.root,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    if (r.status !== 0 || r.stdout.includes('\0')) return [];
    return [
      {
        ...kept[0]!,
        // Before every recorded step; the numbers only have to be distinct.
        seq: i - START_FILES,
        kind: 'read',
        tool: 'Read',
        args: { path },
        effect: 'read',
        failed: false,
        pruned: null,
        result: { ...kept[0]!.result, output: r.stdout, changedFiles: [], truncated: false },
      },
    ];
  });
}

export function buildPlan(ep: Episode, opts: PlanOptions = {}): PlanResult {
  const warnings: string[] = [];
  const recorded = asInsertions(
    ep.actions.filter(
      (a) =>
        a.pruned === null &&
        (a.kind !== 'search' || grepOf(a) !== null || globOf(a) !== null) &&
        !(a.kind === 'other' && a.effect === 'pure'),
    ),
  );
  const blocker = recorded.find((a) => a.kind in UNSUPPORTED);
  if (blocker)
    return {
      ok: false,
      reason: `This task uses ${UNSUPPORTED[blocker.kind]} (${blocker.tool}), which Reflex cannot turn into a script yet.`,
      cause: blocker.kind === 'mcp' || blocker.kind === 'web' ? blocker.kind : 'tool',
      step: `step ${recorded.indexOf(blocker) + 1} of ${recorded.length}, ${describeStep(blocker)}`,
    };
  const changes = recorded.filter(
    (a) =>
      a.kind === 'write' ||
      a.kind === 'edit' ||
      (a.kind === 'shell' && a.effect !== 'read' && a.effect !== 'pure'),
  );
  if (changes.length === 0 && (ep.finalMessage ?? '').length > 280) {
    return {
      ok: false,
      reason:
        'This task is mostly judgment (the result was an answer, not changes); a script would not save much.',
      cause: 'judgment',
    };
  }
  if (recorded.length === 0)
    return {
      ok: false,
      reason: 'Nothing in this task changed anything or produced output worth replaying.',
      cause: 'nothing-to-replay',
    };

  const prompts = ep.prompts.join('\n');
  // A key typed in the request goes with a text for it. A text Claude wrote itself (a translation)
  // would be stored under every later key, so such a run is not a script.
  const own = recorded.find((a) => {
    const entry = entryOf(a);
    return entry !== undefined && !prompts.includes(entry.value);
  });
  if (own && opts.literal !== true)
    return {
      ok: false,
      reason: `Claude wrote the text it put in ${String(own.args.path)} itself, so a script could not write it for another key.`,
      cause: 'judgment',
      step: describeStep(own),
    };
  const preset = opts.bindings !== undefined;
  const bindings: Binding[] = (opts.bindings ?? []).map((b) => ({ ...b }));
  const used = new Set<string>(bindings.map((b) => b.name));
  let nextId = bindings.length + 1;
  const add = (b: Omit<Binding, 'id'>): Binding => {
    const full = { ...b, id: `b${nextId++}` };
    bindings.push(full);
    return full;
  };
  const outputOf = (a: Action) => a.result.output;
  const literal = opts.literal === true;
  const before = literal || preset ? [] : startReads(ep, recorded);
  const kept = [...before, ...recorded];

  if (!literal && !preset) {
    // 1. Parameters: literals the user typed that show up in what Claude did.
    const allInputs = kept.flatMap((a) => inputsOf(a).map((text) => ({ a, text })));
    const args = new Set(kept.flatMap((a) => (a.kind === 'shell' ? [...shellArgs(a)] : [])));
    const vary = opts.vary ?? [];
    const candidates = [
      ...new Set([
        ...promptCandidates(ep.prompts).filter((c) => !opts.fixed?.includes(c)),
        ...vary,
      ]),
    ];
    // A value typed inside a longer one ("2026-11-01" in "reports/2026-11-01.md", "1.2.1" in
    // "## 1.2.1") is the parameter; the longer text becomes a template around it. Taking the
    // longer one froze the inner value (the live eval wrote "since 2026-11-15" for every date).
    const inner = (c: string) =>
      candidates.some(
        (d) =>
          d !== c &&
          d.length >= 3 &&
          (isSpecific(d) || vary.includes(d)) &&
          c.includes(d) &&
          boundaryOk(c, c.indexOf(d), d),
      );
    for (const value of candidates.filter((c) => !inner(c)).sort((x, y) => y.length - x.length)) {
      if (WELL_KNOWN_FILES.has(value)) continue;
      const plainWord = !isSpecific(value) && !vary.includes(value);
      const hit = allInputs.find(({ text }) => {
        if (plainWord) return args.has(value) && text.includes(value);
        const i = text.indexOf(value);
        return i >= 0 && boundaryOk(text, i, value, vary.includes(value));
      });
      if (!hit || bindings.some((b) => b.value.includes(value))) continue;
      const smallVocab = /^(?:patch|minor|major|prerelease|true|false|yes|no|on|off)$/.test(value);
      add({
        value,
        kind: 'param',
        ...(vary.includes(value) ? { loose: true } : {}),
        name: nameFromValue(value, hit.a, prompts, used),
        param: smallVocab
          ? /^(?:patch|minor|major|prerelease)$/.test(value)
            ? {
                type: 'enum',
                options: ['patch', 'minor', 'major'],
                required: false,
                description: 'which part of the version to bump',
              }
            : { type: 'boolean', required: false, description: '' }
          : {
              type: /^\d+$/.test(value) ? 'number' : 'string',
              required: true,
              description: `for example ${value}`,
            },
      });
    }

    // 2. Case variants of parameters ("Card" typed, "card" used in a class name).
    for (const p of [...bindings]) {
      for (const t of ['lower', 'capitalize', 'upper'] as Transform[]) {
        const v = applyTransform(t, p.value);
        if (v === p.value || bindings.some((b) => b.value === v)) continue;
        if (allInputs.some(({ text }) => text.includes(v)))
          add({
            value: v,
            kind: 'derived',
            name: `${p.name}${t === 'lower' ? 'Lower' : t === 'upper' ? 'Upper' : 'Cap'}`,
            derived: { of: p.id, transform: t },
          });
      }
    }

    // Parts of a typed path: `mkdir -p docs/guides` and the address `/docs/guides/setup` for
    // `docs/guides/setup.md`. One word (`docs`, `setup`) could mean anything else, so it stays.
    const made = kept.flatMap((a) =>
      argvLists(a).flatMap((argv) => (argv[0] === 'mkdir' ? argv.slice(1) : [])),
    );
    for (const p of bindings.filter((b) => b.kind === 'param')) {
      for (const t of ['folder', 'no-ext', 'route'] as const) {
        const v = pathPart(t, p.value);
        if (!v?.includes('/') || bindings.some((b) => b.value === v)) continue;
        const written =
          t === 'folder'
            ? made.includes(v)
            : allInputs.some(({ text }) =>
                new RegExp(`(?<![\\w./-])/${escapeRe(v)}(?![\\w./-])`).test(text),
              );
        if (written)
          add({
            value: v,
            kind: 'derived',
            name: `${p.name}Part`,
            derived: { of: p.id, transform: t },
          });
      }
    }

    // 3. Env: the date the task ran.
    const d = new Date(ep.startedAt);
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (allInputs.some(({ text }) => text.includes(today)))
      add({ value: today, kind: 'env', name: 'today', env: 'env.today()' });

    // 4. Derived: specific tokens produced by an earlier step's output.
    // First the version the run moved away from, bare ("1.4.0", also for "v1.4.0"): a manifest
    // it read, or changed, is a steadier source than whatever a command happened to print.
    kept.forEach((a, idx) => {
      for (const m of inputsOf(a)
        .join('\n')
        .matchAll(/(?<![\w.-])v?(\d+(?:\\?\.\d+){2})(?![\w-]|\.\d)/g)) {
        const tok = m[1]!.replace(/\\/g, '');
        if (bindings.some((b) => b.value === tok) || typedIn(ep.prompts, tok)) continue;
        for (let j = idx - 1; j >= 0; j--) {
          const src = kept[j]!;
          if (src.failed || src.kind !== 'read') continue;
          const how = learnExtraction(outputOf(src), tok);
          if (how?.type !== 'json' || applyExtraction(how, outputOf(src)) !== tok) continue;
          add({
            value: tok,
            kind: 'derived',
            name: nameFromValue(tok, a, prompts, used),
            derived: { from: src.seq, how },
          });
          break;
        }
      }
    });

    // Values written regex-escaped in a command (`sed 's/acme-cli@1\.4\.0/...'`): the plain
    // value is a parameter, or found in an earlier output; the escaped one follows it.
    kept.forEach((a, idx) => {
      if (a.kind !== 'shell') return;
      for (const m of String(a.args.command ?? '').matchAll(/\w+(?:\\\.\w+)+/g)) {
        const escaped = m[0];
        const plain = escaped.replace(/\\(.)/g, '$1');
        if (bindings.some((b) => b.value === escaped)) continue;
        let base = bindings.find((b) => b.value === plain);
        for (let j = idx - 1; !base && j >= 0; j--) {
          const src = kept[j]!;
          if (src.failed || src.kind === 'edit' || src.kind === 'write') continue;
          if (searchesFor(src, plain)) continue;
          const out = outputOf(src);
          const how = out.includes(plain) ? learnExtraction(out, plain) : null;
          if (how && applyExtraction(how, out) === plain)
            base = add({
              value: plain,
              kind: 'derived',
              name: nameFromValue(plain, a, prompts, used),
              derived: { from: src.seq, how },
            });
        }
        if (base)
          add({
            value: escaped,
            kind: 'derived',
            name: `${base.name}Escaped`,
            derived: { of: base.id, transform: 'regex-escape' },
          });
      }
    });

    kept.forEach((a, idx) => {
      for (const text of inputsOf(a)) {
        const fromState = (opts.state ?? []).filter((v) => text.includes(v));
        for (const tok of new Set([...salientTokens(text), ...fromState])) {
          const isState = fromState.includes(tok);
          if (!isSpecific(tok) && !isState) continue;
          // `v1.4.0` is a `v` before a value already known: substitution writes it that way.
          if (/^v\d/.test(tok) && bindings.some((b) => b.value === tok.slice(1))) continue;
          if (
            bindings.some((b) => b.value === tok) ||
            (bindings.some((b) => b.value.includes(tok)) && !leftOver(text, tok, bindings))
          )
            continue;
          if (existsSync(join(ep.repo.root, tok))) continue; // a path in the repo is a constant
          // Text the user typed ("# Commits since ...") is the task's own wording, not data to
          // find in a file, even when an earlier file happens to hold it too.
          if (typedIn(ep.prompts, tok)) continue;
          if (!isState && opts.own?.includes(tok)) continue;
          // The text an edit replaces comes from the file itself: look there first.
          const order = [...Array(idx).keys()].reverse();
          if (a.kind === 'edit')
            order.sort(
              (x, y) =>
                Number(kept[y]!.kind === 'read' && kept[y]!.args.path === a.args.path) -
                Number(kept[x]!.kind === 'read' && kept[x]!.args.path === a.args.path),
            );
          for (const j of order) {
            const src = kept[j]!;
            // An edit's or write's result echoes what was written (Claude Code's Edit returns
            // oldString and newString): a value found there came from the agent, not the repo.
            if (src.failed || src.kind === 'edit' || src.kind === 'write') continue;
            if (searchesFor(src, tok)) continue;
            // The start files explain versions and what other runs left, not every word.
            if (before.includes(src) && !isState && !SEMVER.test(tok)) continue;
            const out = outputOf(src);
            // Another run's value is the newest entry it left: prefer the last match.
            const at = text.indexOf(tok);
            const follow = isState ? text.slice(at + tok.length, at + tok.length + 3) : undefined;
            const rules = out.includes(tok) ? learnExtractions(out, tok, follow || undefined) : [];
            const how = isState
              ? (rules.find((r) => r.type === 'regex' && r.source.includes('(?![\\s\\S]*')) ??
                rules[0])
              : rules[0];
            if (how && applyExtraction(how, out) === tok) {
              add({
                value: tok,
                kind: 'derived',
                name: nameFromValue(tok, a, prompts, used),
                derived: { from: src.seq, how },
              });
              break;
            }
          }
          // A version one bump past a derived or typed version.
          if (SEMVER.test(tok) && !bindings.some((b) => b.value === tok)) {
            for (const b of [...bindings]) {
              if (!SEMVER.test(b.value)) continue;
              const part = (['patch', 'minor', 'major'] as const).find(
                (p) => bumpVersion(b.value, p) === tok,
              );
              if (part) {
                add({
                  value: tok,
                  kind: 'derived',
                  name: `next${b.name.charAt(0).toUpperCase()}${b.name.slice(1)}`,
                  derived: { of: b.id, transform: `bump-${part}` },
                });
                break;
              }
            }
          }
        }
      }
    });

    // 5. The next number in a numbered name a step created (`migrations/0003_add_title.sql`
    // after a listing that ends at 0002): one past the highest number the listing shows.
    kept.forEach((a, idx) => {
      if (a.kind !== 'write' || typeof a.args.path !== 'string') return;
      const num = numberedName(a.args.path);
      if (!num || bindings.some((b) => b.value === num)) return;
      for (let j = idx - 1; j >= 0; j--) {
        const src = kept[j]!;
        if (src.failed || src.kind === 'edit' || src.kind === 'write') continue;
        const how = learnNext(outputOf(src), num);
        if (how) {
          add({ value: num, kind: 'derived', name: 'nextNumber', derived: { from: src.seq, how } });
          break;
        }
      }
    });

    // 6. Lists written from an earlier output: `- <subject>` for each line `git log` printed.
    kept.forEach((a, idx) => {
      for (const text of writtenText(a)) {
        for (const block of listBlocks(text)) {
          if (bindings.some((b) => b.value === block)) continue;
          for (let j = idx - 1; j >= 0; j--) {
            const src = kept[j]!;
            if (src.failed || src.kind === 'edit' || src.kind === 'write') continue;
            const how = learnLines(outputOf(src), block);
            if (how) {
              add({
                value: block,
                kind: 'derived',
                name: 'items',
                derived: { from: src.seq, how },
              });
              break;
            }
          }
        }
      }
    });

    // 7. A file written back as the lines it held, sorted (and deduplicated): Claude read it and
    // wrote the result with Write, so the content comes from the read, not from the recording.
    kept.forEach((a, idx) => {
      if (a.kind !== 'write') return;
      const content = textOf(a.args.content);
      if (bindings.some((b) => b.value === content)) return;
      for (let j = idx - 1; j >= 0; j--) {
        const src = kept[j]!;
        if (src.failed || src.kind === 'edit' || src.kind === 'write') continue;
        const how = learnSorted(outputOf(src), content);
        if (how) {
          add({ value: content, kind: 'derived', name: 'sorted', derived: { from: src.seq, how } });
          break;
        }
      }
    });
  }

  // 6. Steps.
  const steps: StepPlan[] = [];
  const stepNames = new Set<string>();
  const uniqueName = (n: string) => {
    let name = n;
    for (let i = 2; stepNames.has(name); i++) name = `${n} (${i})`;
    stepNames.add(name);
    return name;
  };
  const varNames = new Set<string>([...used]);
  const outVar = (a: Action) => {
    const camelize = (s: string) =>
      s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c?: string) => (c ? c.toUpperCase() : ''));
    let base: string;
    if (a.kind === 'search') base = a.tool === 'Glob' ? 'files' : 'matches';
    else if (a.kind === 'read')
      base = `${camelize(
        String(a.args.path ?? 'file')
          .split('/')
          .pop()!,
      )}Text`;
    else {
      const words = ((a.args.commands as { argv: string[] }[] | undefined)?.[0]?.argv ?? [])
        .filter((w) => /^[a-z][a-z0-9-]*$/i.test(w))
        .slice(0, 2);
      base = camelize(words.join('-')) || `step${a.seq}`;
    }
    base = base.replace(/^[^a-zA-Z_]+/, '') || `step${a.seq}`;
    base = base.charAt(0).toLowerCase() + base.slice(1);
    let name = base;
    for (let n = 2; varNames.has(name); n++) name = `${base}${n}`;
    varNames.add(name);
    return name;
  };

  for (const a of kept) {
    if (a.kind === 'read') {
      const path = String(a.args.path);
      const step: StepPlan = { kind: 'read', seq: a.seq, path, outputVar: outVar(a) };
      // A file named by a parameter (`sort the lines of <file>`) is read from that parameter.
      // Only parameters: a derived value may come from a step that runs after this one.
      if (!literal) {
        const tpl = substitute(
          path,
          bindings.filter((b) => b.kind === 'param'),
        );
        if (tpl.some((p) => 'ref' in p)) step.pathTemplate = tpl;
      }
      steps.push(step);
      continue;
    }
    if (a.kind === 'search') {
      const g = grepOf(a);
      if (g) steps.push({ kind: 'grep', seq: a.seq, ...g, outputVar: outVar(a) });
      else steps.push({ kind: 'glob', seq: a.seq, pattern: globOf(a)!, outputVar: outVar(a) });
      continue;
    }
    if (a.kind === 'shell') {
      const command = String(a.args.command ?? '');
      const description = typeof a.args.description === 'string' ? a.args.description : undefined;
      const words = (a.args.commands as { argv: string[] }[] | undefined)?.[0]?.argv ?? [];
      const shell = a.args.shell === 'powershell' ? 'powershell' : 'bash';
      const source =
        shell === 'bash' && a.effect === 'local-write' ? stopOnFailure(command) : command;
      const step: StepPlan = {
        kind: 'sh',
        seq: a.seq,
        name: uniqueName(description ?? `run ${words.slice(0, 2).join(' ')}`.trim()),
        command,
        shell,
        template: literal ? lit(source) : shellTemplate(source, bindings, shell),
        external: a.effect === 'external' || a.effect === 'unknown',
      };
      if (description && description !== step.name) step.comment = description;
      const effects = (a.args.commands as { effect?: string }[] | undefined) ?? [];
      if (
        shell === 'bash' &&
        /;/.test(command.replace(/'[^']*'|"[^"]*"/g, '')) &&
        effects.length > 1 &&
        effects.every((c) => c.effect === 'read' || c.effect === 'pure')
      )
        step.tolerant = true;
      // A read that exited non-zero when recorded (and still answered) is run the same way.
      if ((a.result.exitCode ?? 0) !== 0 && (a.effect === 'read' || a.effect === 'pure'))
        step.tolerant = true;
      step.outputVar = outVar(a);
      steps.push(step);
      continue;
    }
    if (a.kind === 'write') {
      const path = String(a.args.path ?? '');
      const content = textOf(a.args.content);
      const whole = bindings.find(
        (b) =>
          b.value === content && b.derived && 'how' in b.derived && b.derived.how.type === 'sorted',
      );
      let tpl = literal
        ? lit(content)
        : whole
          ? [{ ref: whole.id }]
          : substitute(content, bindings);
      if (!literal && !preset && PROSE_FILE.test(path) && !explained(content, bindings)) {
        const hole = judgmentFor(content, a, kept, ep, used, add);
        if (hole) tpl = [{ ref: hole.id }];
      }
      steps.push({
        kind: 'write',
        seq: a.seq,
        name: uniqueName(`write ${path}`),
        path: literal ? lit(path) : substitute(path, bindings),
        content: tpl,
      });
      continue;
    }
    if (a.kind === 'edit') {
      const path = String(a.args.path ?? '');
      // Checked against the recorded file when it was read in, so the reference replay may use it.
      const entry = entryOf(a);
      if (entry) {
        steps.push({
          kind: 'edit',
          seq: a.seq,
          name: uniqueName(`edit ${path}`),
          path: literal ? lit(path) : substitute(path, bindings),
          hunks: [],
          entry: {
            key: literal ? lit(entry.key) : substitute(entry.key, bindings),
            value: literal ? lit(entry.value) : substitute(entry.value, bindings),
          },
        });
        continue;
      }
      const hunks = ((a.args.hunks as EditHunk[] | undefined) ?? []).map((h) => {
        let newT = literal ? lit(h.new) : substitute(h.new, bindings);
        if (
          !literal &&
          !preset &&
          PROSE_FILE.test(path) &&
          h.new.startsWith(h.old) &&
          h.new.length > h.old.length &&
          !explained(h.new.slice(h.old.length), bindings)
        ) {
          const inserted = h.new.slice(h.old.length);
          const hole = judgmentFor(inserted, a, kept, ep, used, add);
          if (hole) newT = [...lit(h.old), { ref: hole.id }];
        }
        return {
          old: literal ? lit(h.old) : substitute(h.old, bindings),
          new: newT,
          replaceAll: h.replaceAll,
        };
      });
      steps.push({
        kind: 'edit',
        seq: a.seq,
        name: uniqueName(`edit ${path}`),
        path: literal ? lit(path) : substitute(path, bindings),
        hunks,
      });
    }
  }

  // Drop bindings nothing refers to (a derived value only used by a dropped step, say).
  const referenced = new Set<string>();
  const visit = (t: Template) => {
    for (const r of t.flatMap((p) => ('ref' in p ? [p.ref] : []))) {
      if (referenced.has(r)) continue;
      referenced.add(r);
      const b = bindings.find((x) => x.id === r);
      if (b?.derived && 'of' in b.derived) visit([{ ref: b.derived.of }]);
    }
  };
  for (const s of steps) {
    if (s.kind === 'sh') visit(s.template);
    if (s.kind === 'write') {
      visit(s.path);
      visit(s.content);
    }
    if (s.kind === 'edit') {
      visit(s.path);
      if (s.entry) {
        visit(s.entry.key);
        visit(s.entry.value);
      }
      for (const h of s.hunks) {
        visit(h.old);
        visit(h.new);
      }
    }
  }
  const live = bindings.filter((b) => referenced.has(b.id));
  // The user types parameter names, so a parameter gets "version" and the value read from a file
  // gets "version2", whichever was found first.
  for (const b of live.filter((x) => x.kind === 'param')) {
    const base = /^(.*\D)\d+$/.exec(b.name)?.[1];
    const holder = base && bindings.find((x) => x.name === base);
    if (holder && holder.kind !== 'param') [b.name, holder.name] = [holder.name, b.name];
  }
  const liveFrom = new Set(
    live.flatMap((b) => (b.derived && 'from' in b.derived ? [b.derived.from] : [])),
  );
  const liveInputs = new Set(live.flatMap((b) => b.judgment?.inputs ?? []));
  const finalSteps = steps.filter(
    (s) =>
      (s.kind !== 'read' && s.kind !== 'grep' && s.kind !== 'glob') ||
      liveFrom.has(s.seq) ||
      liveInputs.has(s.seq),
  );
  for (const s of finalSteps) {
    if (s.kind === 'sh' && !liveFrom.has(s.seq) && !liveInputs.has(s.seq)) {
      delete s.outputVar;
      // A read-only command kept by pruning was there for its output: show it.
      const a = kept.find((x) => x.seq === s.seq)!;
      if (a.effect === 'read' || a.effect === 'pure') s.logOutput = true;
    }
  }

  const judgments = live.filter((b) => b.kind === 'judgment').length;
  const changing = finalSteps.filter((s) => s.kind !== 'read').length;
  if (judgments > 0 && judgments * 2 > changing) {
    return {
      ok: false,
      reason:
        'This task is mostly judgment (most of its output had to be written fresh); a script would not save much.',
      cause: 'judgment',
      step: `the ${live.find((b) => b.kind === 'judgment')!.judgment!.purpose}`,
    };
  }

  const effects = new Set<EffectClass>();
  for (const a of kept) {
    if ((a.kind === 'read' || a.kind === 'search') && !finalSteps.some((s) => s.seq === a.seq))
      continue;
    if (a.effect !== 'pure') effects.add(a.effect);
  }
  if (effects.has('unknown')) effects.add('external');
  if (effects.has('external') || effects.has('local-write')) effects.add('read');
  const intent = ep.prompts[0] ?? ep.intent;
  // Step names and comments came from Claude's descriptions of this run ("Bump minor
  // version"); show parameters as placeholders so a patch run does not say "minor".
  // Parameters, and values read during the run that hold a number ("Replace version 1.4.0"
  // describes one run only; the script reads that version each time).
  const params = live
    .filter((x) => x.kind === 'param' || (x.kind === 'derived' && /\d/.test(x.value)))
    .sort((x, y) => y.value.length - x.value.length);
  const generalizeText = (text: string) => {
    let t = text;
    for (const b of params) {
      const re = new RegExp(
        `(?<![A-Za-z0-9_.-])(${/^\d/.test(b.value) ? 'v?' : ''})${b.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`,
        'g',
      );
      t = t.replace(re, `$1<${b.name}>`);
    }
    return t;
  };
  for (const st of finalSteps) {
    if (st.kind === 'read' || st.kind === 'grep' || st.kind === 'glob') continue;
    st.name = generalizeText(st.name);
    if (st.kind === 'sh' && st.comment) st.comment = generalizeText(st.comment);
  }
  // Name and describe the general task, not this run of it: "tag <tag> and push the tag".
  let general = (intent.split('\n')[0] ?? '').slice(0, 160);
  let bare = general;
  for (const b of live
    .filter((x) => x.kind === 'param')
    .sort((x, y) => y.value.length - x.value.length)) {
    general = general.split(b.value).join(`<${b.name}>`);
    bare = bare.split(b.value).join(' ');
  }
  const plan: ScriptPlan = {
    name: opts.name ?? slug(bare),
    description: opts.description ?? general.slice(0, 120),
    intent: ep.intent,
    episodeId: ep.id,
    recordedAt: ep.startedAt,
    bindings: live,
    steps: finalSteps,
    effects: EFFECT_ORDER.filter((e) => effects.has(e)),
  };
  return { ok: true, plan, warnings };
}

/** A double-quoted PowerShell string that reads as exactly `value` (no expansion). */
function quotePsDouble(value: string): string {
  if (/^[A-Za-z0-9_./\\:-]+$/.test(value)) return value;
  return `"${value.replace(/[`"$]/g, '`$&')}"`;
}

/** Says what values at the given positions of a program are. */
type Places = (code: string, ranges: { start: number; end: number }[]) => (CodePlace | null)[];

/** The signs that cannot end a piece of an `awk` program or write a file. */
const AWK_TEXT = /^[\p{L}\p{N}_ .:,@#%=/+~!?^-]*$/u;

/**
 * The arguments of a command that are programs themselves (`node -e`, `python3 -c`, `sed`,
 * `awk`), also behind `xargs` or `find -exec`, each with what tells the places of values in it.
 * `command` is the whole command, which may name the files elsewhere (`for f in *.json`).
 */
function programWords(args: string[], command: string): Map<number, Places> {
  const out = new Map<number, Places>();
  const code = inlineCode(args);
  if (code && code.index >= 0)
    out.set(code.index, (text, ranges) => codePlaces(text, code.language, ranges));
  args.forEach((a, i) => {
    const name = /(?:^|[\\/])(g?sed|[gmn]?awk)(?:\.exe)?$/.exec(a)?.[1];
    if (!name) return;
    const rest = args.slice(i + 1);
    if (name.endsWith('sed'))
      for (const { index, from } of sedWords(rest) ?? []) {
        const json =
          /\.json\b/.test(command) &&
          !rest.slice(index + 1).some((w) => /\.(?!json$)[a-z]\w*$/i.test(w));
        out.set(i + 1 + index, (text, ranges) =>
          sedPlaces(
            text.slice(from),
            ranges.map((r) => ({ start: r.start - from, end: r.end - from })),
            json,
          ),
        );
      }
    else
      for (const at of awkWords(rest))
        out.set(i + 1 + at, (text, ranges) =>
          ranges.map((r) => (AWK_TEXT.test(text.slice(r.start, r.end)) ? 'awk' : null)),
        );
  });
  return out;
}

/**
 * `substitute` for the code of a small program: each reference knows its place in the code. A
 * value that stands where no other value could be written safely stays as it was recorded.
 * `quoted`: the text stands between double quotes in Bash, where a backslash hides `"`, `\`,
 * `$` and a backquote.
 */
function programParts(text: string, bindings: Binding[], places: Places, quoted = false): Template {
  const parts = substitute(text, bindings);
  if (!parts.some((p) => 'ref' in p)) return parts;
  // Where each character of the text is in the code.
  const at: number[] = [];
  let code = '';
  for (let i = 0; i < text.length; i++) {
    at.push(code.length);
    if (quoted && text[i] === '\\' && /["\\$`\n]/.test(text[i + 1] ?? '')) {
      at.push(code.length);
      if (text[++i] === '\n') continue;
    }
    code += text[i];
  }
  at.push(code.length);
  const recorded = (p: Part) => ('ref' in p ? bindings.find((b) => b.id === p.ref)!.value : p.lit);
  let pos = 0;
  const ranges = parts.map((p) => {
    const start = pos;
    pos += recorded(p).length;
    return { start: at[start]!, end: at[pos]! };
  });
  const found = places(code, ranges);
  const out: Part[] = [];
  parts.forEach((p, i) => {
    const place = 'ref' in p ? found[i] : null;
    const last = out.at(-1);
    if (!('ref' in p) || !place) {
      if (last && 'lit' in last) last.lit += recorded(p);
      else out.push({ lit: recorded(p) });
      return;
    }
    // The dot in front goes with the value: `.promo` or `["free-shipping"]`.
    if (place === 'member' && last && 'lit' in last) {
      last.lit = last.lit.slice(0, -1);
      if (last.lit === '') out.pop();
    }
    out.push({ ref: p.ref, code: place });
  });
  return out;
}

/** What a reference is replaced with in the recorded command. */
function recordedText(p: Part, bindings: Binding[]): string {
  if ('lit' in p) return p.lit;
  const value = bindings.find((b) => b.id === p.ref)?.value ?? '';
  return p.code === 'member' ? `.${value}` : value;
}

/** PowerShell source for a recorded command with binding references spliced into its words. */
function powerShellTemplate(command: string, bindings: Binding[]): Template {
  const list = parsePowerShell(command);
  if (!list) return scriptTemplate(command, bindings);
  const words = list.items.flatMap((i) =>
    i.commands.flatMap((c) => [
      ...c.words,
      ...c.redirects.flatMap((r) => (r.target ? [r.target] : [])),
    ]),
  );
  const programs = new Map<PsWord, Places>();
  for (const c of list.items.flatMap((i) => i.commands))
    for (const [i, places] of programWords(
      c.words.map((w) => w.value),
      command,
    ))
      programs.set(c.words[i]!, places);
  const split = (w: PsWord): Template => {
    const places = programs.get(w);
    return places ? programParts(w.value, bindings, places) : substitute(w.value, bindings);
  };
  const out: Part[] = [];
  let pos = 0;
  for (const w of words.sort((x, y) => x.start - y.start)) {
    if (w.expands) continue;
    const parts = split(w);
    if (!parts.some((p) => 'ref' in p)) continue;
    if (w.start > pos) out.push({ lit: command.slice(pos, w.start) });
    // Literal pieces next to a value are quoted. They take double quotes: values are
    // single-quoted at run time, and `'a''b'` is one string with a quote in it, not two strings.
    // PowerShell reads the pieces as one argument only when the token starts unquoted (`"a"'b'`
    // is two arguments), so a quoted first piece gives up its first letter: `c"hore: "'1.2'`.
    // A token that still opens with a quote fails the check below and stays literal.
    parts.forEach((p, k) => {
      if ('ref' in p) out.push(p);
      else if (k === 0 && parts.length > 1 && /^[A-Za-z_]/.test(p.lit))
        out.push({ lit: p.lit[0]! + (p.lit.length > 1 ? quotePsDouble(p.lit.slice(1)) : '') });
      else out.push({ lit: quotePsDouble(p.lit) });
    });
    pos = w.end;
  }
  if (pos < command.length) out.push({ lit: command.slice(pos) });
  const filled = out.map((p) => ('ref' in p ? quotePs(recordedText(p, bindings)) : p.lit)).join('');
  if (canonicalPowerShell(filled) === canonicalPowerShell(command)) return out;
  const heads = new Set(list.items.flatMap((i) => i.commands.map((c) => c.words[0])));
  return singleQuoted(
    command,
    words.filter((w) => !w.expands && !heads.has(w)),
    bindings,
    split,
  );
}

/**
 * The same command with each word that holds a value as one single-quoted string, for words that
 * start with the value: `Add-Content _redirects '/api /v2/api 301'`.
 */
function singleQuoted(
  command: string,
  words: PsWord[],
  bindings: Binding[],
  split: (w: PsWord) => Template,
): Template {
  const out: Part[] = [];
  let pos = 0;
  for (const w of words) {
    const parts = split(w);
    if (!parts.some((p) => 'ref' in p)) continue;
    out.push({ lit: `${command.slice(pos, w.start)}'` });
    for (const p of parts)
      out.push('ref' in p ? { ...p, raw: true, quote: "'" } : { lit: p.lit.replace(/'/g, "''") });
    out.push({ lit: "'" });
    pos = w.end;
  }
  out.push({ lit: command.slice(pos) });
  const filled = out
    .map((p) => ('ref' in p ? recordedText(p, bindings).replace(/'/g, "''") : p.lit))
    .join('');
  return canonicalPowerShell(filled) === canonicalPowerShell(command) ? out : lit(command);
}

/**
 * A small PowerShell script (`foreach`, `[IO.File]`, string methods; see `classifyScript`) with
 * values spliced into its single-quoted strings only: `.Replace('acme-cli@1.5.0', ...)`. Those
 * strings are data, a value's quotes are doubled at run time, and nothing else is touched.
 */
function scriptTemplate(command: string, bindings: Binding[]): Template {
  if (!classifyScript(command)) return lit(command);
  const out: Part[] = [];
  let pos = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === '#' && (i === 0 || /\s/.test(command[i - 1]!))) {
      const nl = command.indexOf('\n', i);
      i = nl === -1 ? command.length : nl;
    } else if (c === '@' && (command[i + 1] === "'" || command[i + 1] === '"')) {
      const close = command.indexOf(`\n${command[i + 1]}@`, i);
      if (close === -1) return lit(command);
      i = close + 2;
    } else if (c === '"') {
      let j = i + 1;
      while (j < command.length && command[j] !== '"') j += command[j] === '`' ? 2 : 1;
      i = j;
    } else if (c === "'") {
      let j = i + 1;
      let value = '';
      for (;;) {
        if (j >= command.length) return lit(command);
        if (command[j] === "'" && command[j + 1] === "'") {
          value += "'";
          j += 2;
        } else if (command[j] === "'") break;
        else value += command[j++];
      }
      const parts = /[\u2018-\u201b]/.test(value) ? [] : substitute(value, bindings);
      if (parts.some((p) => 'ref' in p)) {
        out.push({ lit: `${command.slice(pos, i)}'` });
        for (const p of parts)
          out.push(
            'ref' in p ? { ref: p.ref, raw: true, quote: "'" } : { lit: p.lit.replace(/'/g, "''") },
          );
        out.push({ lit: "'" });
        pos = j + 1;
      }
      i = j;
    }
  }
  if (out.length === 0) return lit(command);
  if (pos < command.length) out.push({ lit: command.slice(pos) });
  const filled = out
    .map((p) =>
      'ref' in p ? (bindings.find((b) => b.id === p.ref)?.value ?? '').replace(/'/g, "''") : p.lit,
    )
    .join('');
  return filled === command ? out : lit(command);
}

/**
 * Values inside quoted heredoc bodies (`cat >> f <<'EOF'`, `git commit -F- <<'EOF'`,
 * `"$(cat <<'EOF' ... EOF)"`). Bash reads those bodies as plain text, so a value goes in as-is.
 * Words outside the bodies stay literal, and an unquoted heredoc (which expands `$`) keeps the
 * whole command literal: if a run needs a value there, verification says so.
 */
function heredocTemplate(command: string, bindings: Binding[]): Template {
  const bodies: { start: number; end: number }[] = [];
  const op = /(?<!<)<<(?!<)-?[ \t]*(\\?)(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g;
  for (let m = op.exec(command); m; m = op.exec(command)) {
    if (!m[1] && !m[2]) return lit(command);
    const nl = command.indexOf('\n', m.index);
    if (nl === -1) return lit(command);
    const start = nl + 1;
    const close = new RegExp(`^[\\t]*${m[3]}\\r?$`, 'm');
    const rest = command.slice(start);
    const hit = close.exec(rest);
    if (!hit) return lit(command);
    bodies.push({ start, end: start + hit.index });
    op.lastIndex = start + hit.index;
  }
  const programs = new Map<string, Places>();
  for (const c of allCommands(tryParseBash(command) ?? { items: [] })) {
    const code = inlineCode(argv(c));
    if (code?.code !== null) continue;
    for (const r of c.redirects)
      if (r.heredoc)
        programs.set(r.heredoc.body, (text, ranges) => codePlaces(text, code.language, ranges));
  }
  const out: Part[] = [];
  let pos = 0;
  for (const b of bodies) {
    const body = command.slice(b.start, b.end);
    const single = bindings.filter((x) => !x.value.includes('\n'));
    const places = programs.get(body);
    const parts = places ? programParts(body, single, places) : substitute(body, single);
    if (!parts.some((p) => 'ref' in p)) continue;
    if (b.start > pos) out.push({ lit: command.slice(pos, b.start) });
    for (const p of parts) out.push('ref' in p ? { ...p, raw: true } : p);
    pos = b.end;
  }
  if (out.length === 0) return lit(command);
  if (pos < command.length) out.push({ lit: command.slice(pos) });
  const filled = out.map((p) => recordedText(p, bindings)).join('');
  return filled === command ? out : lit(command);
}

/** Programs whose failure means the step did not do its work. */
const EDITORS = /^(?:node|python3?|perl|sed)$/;

/**
 * `node -e '...'; git diff --stat` reports how `git diff` went: a program that crashed looks like
 * a success. The program then stops the step: `node -e '...' || exit 1; git diff --stat`.
 */
export function stopOnFailure(command: string): string {
  if (/<</.test(command)) return command;
  const list = tryParseBash(command);
  const ends = list && listEnds(command);
  if (!list || !ends || list.items.some((i) => i.op === '&')) return command;
  const program = (i: number): string => {
    const c = list.items[i]!.pipeline.commands.at(-1)!;
    if (c.type !== 'command') return '';
    const args = argv(c);
    return (args[0] === 'do' || args[0] === 'then' ? args[1] : args[0]) ?? '';
  };
  let out = '';
  let pos = 0;
  list.items.forEach((item, i) => {
    if (item.op !== ';' || item.pipeline.negated || !EDITORS.test(program(i))) return;
    // `[ -f x ] && sed ...` may skip the program on purpose; `cd src && sed ...` does not.
    for (let k = i - 1; k >= 0 && list.items[k]!.op !== ';'; k--)
      if (list.items[k]!.op !== '&&' || !(program(k) === 'cd' || EDITORS.test(program(k)))) return;
    out += `${command.slice(pos, ends[i])} || exit 1`;
    pos = ends[i]!;
  });
  return out + command.slice(pos);
}

/** Shell source for a recorded command with binding references spliced into its words. */
export function shellTemplate(
  command: string,
  bindings: Binding[],
  shell: 'bash' | 'powershell' = 'bash',
): Template {
  if (bindings.length === 0) return lit(command);
  if (shell === 'powershell') return powerShellTemplate(command, bindings);
  const list = tryParseBash(command);
  if (!list) return lit(command);
  if (/<</.test(command)) return heredocTemplate(command, bindings);
  const out: Part[] = [];
  let pos = 0;
  const words = list.items.flatMap((i) =>
    i.pipeline.commands.flatMap((c) =>
      c.type === 'command'
        ? [...c.assignments, ...c.words, ...c.redirects.map((r) => r.target)]
        : [],
    ),
  );
  const programs = new Map<unknown, Places>();
  for (const c of allCommands(list))
    for (const [i, places] of programWords(argv(c), command)) programs.set(c.words[i], places);
  for (const w of words) {
    // `"locales/$l.json ..."`: the shell fills in `$l`, so the text around a value keeps its
    // double quotes and the value goes between them.
    const filledIn = w.expands;
    if (filledIn && (w.substitutions.length > 0 || !/^"(?:[^"\\]|\\[\s\S])*"$/.test(w.text)))
      continue;
    const start = command.indexOf(w.text, pos);
    if (start === -1) continue;
    const text = filledIn ? w.text.slice(1, -1) : w.value;
    const places = programs.get(w);
    const parts = places
      ? programParts(text, bindings, places, filledIn)
      : substitute(text, bindings);
    if (!parts.some((p) => 'ref' in p)) continue;
    if (start > pos) out.push({ lit: command.slice(pos, start) });
    for (const p of parts)
      out.push(
        'ref' in p
          ? p
          : { lit: filledIn ? `"${p.lit}"` : quoteArg(p.lit) === p.lit ? p.lit : quoteArg(p.lit) },
      );
    pos = start + w.text.length;
  }
  if (pos < command.length) out.push({ lit: command.slice(pos) });
  // Sanity: the template must still parse once references are filled with their values.
  const filled = out
    .map((p) => ('ref' in p ? quoteArg(recordedText(p, bindings)) : p.lit))
    .join('');
  try {
    parseBash(filled);
  } catch {
    return lit(command);
  }
  return out;
}

/**
 * A Grep call as `fs.grep` can repeat it, or null: Glob, context lines (`-A`, `-B`, `-C`),
 * file types, multiline and other options `fs.grep` does not have stay unreplayable.
 */
function grepOf(a: Action): Omit<GrepStep, 'kind' | 'seq' | 'outputVar'> | null {
  if (a.kind !== 'search' || a.tool !== 'Grep' || typeof a.args.pattern !== 'string') return null;
  const known = new Set(['pattern', 'path', 'glob', 'output_mode', '-i', '-n', 'head_limit']);
  if (Object.keys(a.args).some((k) => !known.has(k))) return null;
  if (a.args['-n'] === false || a.args.head_limit !== undefined) return null;
  const mode =
    a.args.output_mode === 'content'
      ? 'content'
      : a.args.output_mode === 'count'
        ? 'count'
        : 'files';
  return {
    pattern: a.args.pattern,
    opts: {
      ...(typeof a.args.path === 'string' ? { path: a.args.path } : {}),
      ...(typeof a.args.glob === 'string' ? { glob: a.args.glob } : {}),
      ...(a.args['-i'] === true ? { ignoreCase: true } : {}),
      ...(mode === 'content' ? {} : { mode }),
    },
  };
}

/**
 * A Write that keeps what the file held and adds to it (read `# Changelog\n`, then write
 * `# Changelog\n\n## v0.2.0 ...`) is an insertion after that text, not a rewrite: as an edit it
 * still works when the file has grown since (a later run's section below the heading).
 */
function asInsertions(actions: Action[]): Action[] {
  const lastRead = new Map<string, string>();
  return actions.map((a) => {
    const path = typeof a.args.path === 'string' ? a.args.path : '';
    if (
      a.kind === 'read' &&
      path &&
      !a.failed &&
      !a.result.truncated &&
      a.args.offset === undefined &&
      a.args.limit === undefined
    )
      lastRead.set(path, a.result.output);
    if (a.kind === 'edit') {
      const before = lastRead.get(path);
      lastRead.delete(path);
      return settledEdit(a, before);
    }
    if (a.kind === 'shell' && a.effect !== 'read' && a.effect !== 'pure') lastRead.delete(path);
    if (a.kind !== 'write') return a;
    const before = lastRead.get(path);
    const content = textOf(a.args.content);
    lastRead.delete(path);
    if (!before || before.trim() === '' || content === before || !content.startsWith(before))
      return a;
    return settledEdit(
      {
        ...a,
        kind: 'edit',
        args: { path, hunks: [{ old: before, new: content, replaceAll: false }] },
      },
      before,
    );
  });
}

/**
 * An insertion after blank lines, moved up to the line they follow: adding `X\n\n` after
 * `# Changelog\n\n` is the same change as adding `\nX\n` after `# Changelog\n`, and only the
 * second still applies to a changelog that is just `# Changelog\n`. Only when the file read
 * before the edit holds the shorter anchor exactly once.
 */
function settledEdit(a: Action, before: string | undefined): Action {
  const hunks = a.args.hunks;
  if (before === undefined || !Array.isArray(hunks) || hunks.length !== 1) return a;
  const h = hunks[0] as { old?: unknown; new?: unknown; replaceAll?: unknown };
  if (typeof h.old !== 'string' || typeof h.new !== 'string' || h.replaceAll === true) return a;
  let { old, new: next } = h;
  if (!next.startsWith(old) || next.length === old.length) return a;
  const once = (s: string) =>
    before.indexOf(s) !== -1 && before.indexOf(s) === before.lastIndexOf(s);
  while (old.endsWith('\n\n') && next.endsWith('\n') && once(old.slice(0, -1))) {
    old = old.slice(0, -1);
    next = next.slice(0, -1);
  }
  if (old === h.old) return a;
  return { ...a, args: { ...a.args, hunks: [{ ...h, old, new: next }] } };
}

/** A Glob call as an `fs.glob` pattern (its folder joined in), or null. */
function globOf(a: Action): string | null {
  if (a.kind !== 'search' || a.tool !== 'Glob' || typeof a.args.pattern !== 'string') return null;
  if (Object.keys(a.args).some((k) => k !== 'pattern' && k !== 'path')) return null;
  const dir =
    typeof a.args.path === 'string' ? a.args.path.replace(/\\/g, '/').replace(/\/+$/, '') : '';
  if (dir.startsWith('/') || /^[A-Za-z]:/.test(dir)) return null; // outside the repo
  return dir && dir !== '.' ? `${dir}/${a.args.pattern}` : a.args.pattern;
}

/** Whether `tok` is a whole word of one of the prompts. */
export function typedIn(prompts: string[], tok: string): boolean {
  const re = new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRe(tok)}(?![A-Za-z0-9_])`);
  return prompts.some((p) => re.test(p));
}

/** Text an action wrote: a new file's content, or what each edit inserted. */
function writtenText(a: Action): string[] {
  if (a.kind === 'write') return [textOf(a.args.content)];
  if (a.kind !== 'edit') return [];
  return ((a.args.hunks as EditHunk[] | undefined) ?? []).map((h) =>
    h.new.startsWith(h.old) ? h.new.slice(h.old.length) : h.new,
  );
}

/** Runs of two or more consecutive list lines (`- a`, `* b`, `1. c`) in written text. */
function listBlocks(text: string): string[] {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 2) out.push(run.join('\n'));
    run = [];
  };
  for (const line of text.split('\n')) {
    if (/^(?:[-*+] |\d+\. )\S/.test(line)) run.push(line);
    else flush();
  }
  flush();
  return out;
}

/** Whether parameters and earlier outputs account for most of the text (no hole needed). */
function explained(text: string, bindings: Binding[]): boolean {
  const literalChars = substitute(text, bindings).reduce(
    (n, p) => n + ('lit' in p ? p.lit.trim().length : 0),
    0,
  );
  return text.trim().length > 0 && literalChars <= text.trim().length * 0.4;
}

function judgmentFor(
  text: string,
  a: Action,
  kept: Action[],
  ep: Episode,
  used: Set<string>,
  add: (b: Omit<Binding, 'id'>) => Binding,
): Binding | null {
  const toks = [...salientTokens(text)];
  if (toks.length < 3) return null;
  let best: { a: Action; share: number } | null = null;
  for (const src of kept) {
    if (src.seq >= a.seq || src.failed || src.kind === 'write' || src.kind === 'edit') continue;
    const out = src.result.output;
    if (out.includes(text.trim())) continue;
    const share = toks.filter((t) => out.includes(t)).length / toks.length;
    if (share >= 0.4 && (!best || share > best.share)) best = { a: src, share };
  }
  if (!best) return null;
  const path = String(a.args.path ?? 'the file');
  let name = 'entry';
  const base = /changelog/i.test(path)
    ? 'changelogEntry'
    : /readme/i.test(path)
      ? 'readmeSection'
      : 'content';
  name = base;
  for (let n = 2; used.has(name); n++) name = `${base}${n}`;
  used.add(name);
  const example = text.length > 1500 ? `${text.slice(0, 1500)}\n...` : text;
  return add({
    value: text,
    kind: 'judgment',
    name,
    judgment: {
      purpose: `${a.kind === 'edit' ? 'new section for' : 'content of'} ${path}`,
      inputs: [best.a.seq],
      instructions: `Task: ${ep.prompts[0] ?? ep.intent}\nWrite the ${a.kind === 'edit' ? 'text to insert into' : 'full content of'} ${path} from the input. Match the format of this earlier result:\n${example}`,
      maxOutputTokens: Math.min(2000, Math.max(200, Math.ceil(text.length / 2))),
    },
  });
}
