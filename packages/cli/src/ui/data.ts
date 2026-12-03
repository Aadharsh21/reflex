// What the dashboard shows, computed from the local index, the script library and run journals.
// Read-only. Every saving is measured: a script's baseline is what Claude spent (from its own
// transcript) on the recorded tasks the script was built from; a run's cost is what its AI holes
// spent. Scripts without a measured source task show no saving rather than a guess.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { builtinEnabled, builtinSettings } from '@reflex/core/builtins';
import { homePaths } from '@reflex/core/home';
import type { Episode } from '@reflex/core/ir';
import { findRepoRoot } from '@reflex/core/paths';
import { PRICES_AS_OF, totalTokens } from '@reflex/core/usage';
import type { RunRow, SuggestionRow } from '@reflex/store';
import type { Ctx } from '../env.ts';
import { listBuiltins, listScripts, type ScriptEntry } from '../library.ts';
import { scriptEpisodeIds } from '../promote.ts';
import { readTriggers } from '../triggers.ts';

const DAY = 86_400_000;

export interface Money {
  tokens: number;
  usd: number;
}

interface JournalOp {
  t: 'op';
  kind: string;
  effect: string;
  detail: string;
  outcome: string;
  durationMs: number;
  exitCode?: number;
  step?: number;
  usage?: { inputTokens: number; outputTokens: number; costUsd: number };
  cached?: boolean;
  learned?: boolean;
}
interface JournalStep {
  index: number;
  name: string;
  external: boolean;
  status: 'ok' | 'error' | 'running';
  durationMs: number;
  replayed: boolean;
  error?: string;
  ops: JournalOp[];
}
export interface RunJournal {
  steps: JournalStep[];
  logs: string[];
  holes: JournalOp[];
  spent: Money;
  durationMs: number | null;
}

const journalCache = new Map<string, { key: string; value: RunJournal }>();

/** A run's steps, holes and logs from its journal (cached by size and time while unchanged). */
export function readRunJournal(file: string): RunJournal {
  let key = '';
  try {
    const st = statSync(file);
    key = `${st.size}:${st.mtimeMs}`;
  } catch {
    return { steps: [], logs: [], holes: [], spent: { tokens: 0, usd: 0 }, durationMs: null };
  }
  const hit = journalCache.get(file);
  if (hit?.key === key) return hit.value;
  const steps = new Map<number, JournalStep>();
  const logs: string[] = [];
  const holes: JournalOp[] = [];
  let durationMs: number | null = null;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (e.t === 'step-start') {
      const index = Number(e.index);
      steps.set(index, {
        index,
        name: String(e.name),
        external: e.external === true,
        status: 'running',
        durationMs: 0,
        replayed: false,
        ops: [],
      });
    } else if (e.t === 'step') {
      const index = Number(e.index);
      const s = steps.get(index) ?? {
        index,
        name: String(e.name),
        external: false,
        status: 'running',
        durationMs: 0,
        replayed: false,
        ops: [],
      };
      s.status = e.status === 'error' ? 'error' : 'ok';
      s.durationMs = Number(e.durationMs) || 0;
      s.replayed = e.replayed === true;
      if (typeof e.error === 'string') s.error = e.error.slice(0, 2000);
      steps.set(index, s);
    } else if (e.t === 'op') {
      const op = e as unknown as JournalOp;
      const slim: JournalOp = { ...op, detail: String(op.detail).slice(0, 500) };
      if (typeof op.step === 'number') steps.get(op.step)?.ops.push(slim);
      if (op.kind === 'hole') holes.push(slim);
    } else if (e.t === 'log' && logs.length < 200) logs.push(String(e.message).slice(0, 2000));
    else if (e.t === 'end') durationMs = Number(e.durationMs) || null;
  }
  const spent = holes.reduce(
    (a, h) => ({
      tokens: a.tokens + (h.usage ? h.usage.inputTokens + h.usage.outputTokens : 0),
      usd: a.usd + (h.usage?.costUsd ?? 0),
    }),
    { tokens: 0, usd: 0 },
  );
  const value = {
    steps: [...steps.values()].sort((a, b) => a.index - b.index),
    logs,
    holes,
    spent,
    durationMs,
  };
  journalCache.set(file, { key, value });
  if (journalCache.size > 2000) journalCache.delete(journalCache.keys().next().value!);
  return value;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export interface Baseline extends Money {
  /** Recorded tasks it is measured from. */
  from: number;
}

/** What Claude spent on the recorded tasks a script was built from (median), or null. */
export function scriptBaseline(
  entry: ScriptEntry,
  episode: (id: string) => Episode | null,
): Baseline | null {
  if (entry.scope === 'builtin') return null;
  const measured = scriptEpisodeIds(entry)
    .map(episode)
    .filter((e): e is Episode => !!e && !e.baseline.estimated && totalTokens(e.baseline) > 0);
  if (!measured.length) return null;
  return {
    tokens: Math.round(median(measured.map((e) => totalTokens(e.baseline)))),
    usd: median(measured.map((e) => e.baseline.costUsd ?? 0)),
    from: measured.length,
  };
}

const holeNames = (source: string) => [
  ...new Set(
    [...source.matchAll(/\bhole\.(\w+)\(\s*['"`]([^'"`]+)/g)].map((m) => `${m[1]} ${m[2]}`),
  ),
];

export interface ScriptSummary {
  name: string;
  scope: string;
  description: string;
  effects: string[];
  params: { name: string; type: string; required: boolean; description?: string }[];
  holes: string[];
  versions: number;
  cases: number;
  runs: number;
  okRuns: number;
  lastRun: number | null;
  baseline: Baseline | null;
  saved: Money;
  spent: Money;
}

interface Context {
  ctx: Ctx;
  entries: ScriptEntry[];
  runs: RunRow[];
  baselines: Map<string, Baseline | null>;
}

function load(ctx: Ctx): Context {
  const store = ctx.store();
  const entries = listScripts(ctx.cwd, ctx.env, { all: true });
  const cache = new Map<string, Episode | null>();
  const episode = (id: string) => {
    if (!cache.has(id)) cache.set(id, store.episode(id));
    return cache.get(id)!;
  };
  const baselines = new Map(entries.map((e) => [e.name, scriptBaseline(e, episode)] as const));
  return { ctx, entries, runs: store.listRuns(5000), baselines };
}

/** Savings of one finished live run: baseline minus what its holes spent. Null if unmeasured. */
function runSaving(
  run: RunRow,
  base: Baseline | null | undefined,
): { saved: Money; spent: Money } | null {
  const spent = readRunJournal(run.journal).spent;
  if (!base || run.mode !== 'live' || run.status !== 'ok')
    return { saved: { tokens: 0, usd: 0 }, spent };
  return {
    saved: {
      tokens: Math.max(0, base.tokens - spent.tokens),
      usd: Math.max(0, base.usd - spent.usd),
    },
    spent,
  };
}

function cardOf(entry: ScriptEntry): { effects: string[]; params: ScriptSummary['params'] } {
  try {
    const c = JSON.parse(readFileSync(join(entry.dir, 'card.json'), 'utf8')) as {
      effects?: string[];
      params?: { name: string; type: string; required: boolean; description?: string }[];
    };
    return {
      effects: c.effects ?? [],
      params: (c.params ?? []).map(({ name, type, required, description }) => ({
        name,
        type,
        required,
        ...(description ? { description } : {}),
      })),
    };
  } catch {
    return { effects: [], params: [] };
  }
}

const count = (dir: string, re: RegExp) => {
  try {
    return readdirSync(dir).filter((f) => re.test(f)).length;
  } catch {
    return 0;
  }
};

export function library(ctx: Ctx): ScriptSummary[] {
  const c = load(ctx);
  return c.entries.map((e) => {
    const runs = c.runs.filter((r) => r.script === e.name);
    let saved = { tokens: 0, usd: 0 };
    let spent = { tokens: 0, usd: 0 };
    for (const r of runs) {
      const s = runSaving(r, c.baselines.get(e.name));
      if (!s) continue;
      saved = { tokens: saved.tokens + s.saved.tokens, usd: saved.usd + s.saved.usd };
      spent = { tokens: spent.tokens + s.spent.tokens, usd: spent.usd + s.spent.usd };
    }
    let source = '';
    try {
      source = readFileSync(e.file, 'utf8');
    } catch {}
    return {
      name: e.name,
      scope: e.scope,
      description: e.description,
      ...cardOf(e),
      holes: holeNames(source),
      versions: count(join(e.dir, 'versions'), /\.ts$/) + 1,
      cases: count(join(e.dir, 'tests'), /\.json$/),
      runs: runs.length,
      okRuns: runs.filter((r) => r.status === 'ok').length,
      lastRun: runs[0]?.startedAt ?? null,
      baseline: c.baselines.get(e.name) ?? null,
      saved,
      spent,
    };
  });
}

export interface Overview {
  saved: Money;
  spent: Money;
  runs: number;
  okRuns: number;
  measuredRuns: number;
  scripts: number;
  pendingSuggestions: number;
  /** Last 30 days, oldest first, local midnight boundaries. */
  days: { day: string; runs: number; saved: Money; spent: Money }[];
  top: { name: string; saved: Money; runs: number }[];
  pricesAsOf: string;
}

export function overview(ctx: Ctx, now = Date.now()): Overview {
  const c = load(ctx);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const first = start.getTime() - 29 * DAY;
  const days = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(first + i * DAY + DAY / 2);
    return {
      day: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      runs: 0,
      saved: { tokens: 0, usd: 0 },
      spent: { tokens: 0, usd: 0 },
    };
  });
  let saved = { tokens: 0, usd: 0 };
  let spent = { tokens: 0, usd: 0 };
  let measuredRuns = 0;
  const per = new Map<string, { saved: Money; runs: number }>();
  for (const r of c.runs) {
    if (r.mode !== 'live') continue;
    const base = c.baselines.get(r.script);
    const s = runSaving(r, base);
    if (!s) continue;
    spent = { tokens: spent.tokens + s.spent.tokens, usd: spent.usd + s.spent.usd };
    if (base && r.status === 'ok') measuredRuns++;
    saved = { tokens: saved.tokens + s.saved.tokens, usd: saved.usd + s.saved.usd };
    const p = per.get(r.script) ?? { saved: { tokens: 0, usd: 0 }, runs: 0 };
    p.runs++;
    p.saved = { tokens: p.saved.tokens + s.saved.tokens, usd: p.saved.usd + s.saved.usd };
    per.set(r.script, p);
    // Day buckets by local calendar day (DST-safe: compare dates, not millisecond offsets).
    const d = new Date(r.startedAt);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const bucket = days.find((x) => x.day === key);
    if (bucket) {
      bucket.runs++;
      bucket.saved = {
        tokens: bucket.saved.tokens + s.saved.tokens,
        usd: bucket.saved.usd + s.saved.usd,
      };
      bucket.spent = {
        tokens: bucket.spent.tokens + s.spent.tokens,
        usd: bucket.spent.usd + s.spent.usd,
      };
    }
  }
  const live = c.runs.filter((r) => r.mode === 'live');
  return {
    saved,
    spent,
    runs: live.length,
    okRuns: live.filter((r) => r.status === 'ok').length,
    measuredRuns,
    scripts: c.entries.filter((e) => e.scope !== 'builtin').length,
    pendingSuggestions: ctx.store().suggestions().length,
    days,
    top: [...per]
      .map(([name, p]) => ({ name, ...p }))
      .sort(
        (a, b) => b.saved.usd - a.saved.usd || b.saved.tokens - a.saved.tokens || b.runs - a.runs,
      )
      .slice(0, 8),
    pricesAsOf: PRICES_AS_OF,
  };
}

export interface RunSummary {
  id: string;
  script: string;
  scope: string;
  mode: string;
  status: string;
  startedAt: number;
  durationMs: number | null;
  params: Record<string, unknown>;
  error: string | null;
  saved: Money | null;
  spent: Money;
}

export function runs(ctx: Ctx, opts: { script?: string; limit?: number } = {}): RunSummary[] {
  const c = load(ctx);
  return c.runs
    .filter((r) => !opts.script || r.script === opts.script)
    .slice(0, Math.min(opts.limit ?? 100, 1000))
    .map((r) => {
      const j = readRunJournal(r.journal);
      const base = c.baselines.get(r.script);
      const s = runSaving(r, base);
      return {
        id: r.id,
        script: r.script,
        scope: r.scope,
        mode: r.mode,
        status: r.status,
        startedAt: r.startedAt,
        durationMs: j.durationMs ?? (r.endedAt ? r.endedAt - r.startedAt : null),
        params: r.params,
        error: r.error,
        saved: base && r.mode === 'live' && r.status === 'ok' ? (s?.saved ?? null) : null,
        spent: j.spent,
      };
    });
}

export function run(
  ctx: Ctx,
  id: string,
): (RunSummary & { journal: RunJournal; baseline: Baseline | null }) | null {
  const c = load(ctx);
  const r = c.runs.find((x) => x.id === id);
  if (!r) return null;
  const [summary] = runs({ ...ctx }, { script: r.script, limit: 1000 }).filter((x) => x.id === id);
  return summary
    ? {
        ...summary,
        journal: readRunJournal(r.journal),
        baseline: c.baselines.get(r.script) ?? null,
      }
    : null;
}

export interface HoleSummary {
  script: string;
  hole: string;
  calls: number;
  cached: number;
  learned: number;
  spent: Money;
}

export function holes(ctx: Ctx): HoleSummary[] {
  const c = load(ctx);
  const per = new Map<string, HoleSummary>();
  for (const r of c.runs) {
    if (r.mode !== 'live') continue;
    for (const h of readRunJournal(r.journal).holes) {
      const key = `${r.script}\0${h.detail}`;
      const e = per.get(key) ?? {
        script: r.script,
        hole: h.detail,
        calls: 0,
        cached: 0,
        learned: 0,
        spent: { tokens: 0, usd: 0 },
      };
      e.calls++;
      if (h.cached) e.cached++;
      if (h.learned) e.learned++;
      if (h.usage)
        e.spent = {
          tokens: e.spent.tokens + h.usage.inputTokens + h.usage.outputTokens,
          usd: e.spent.usd + h.usage.costUsd,
        };
      per.set(key, e);
    }
  }
  return [...per.values()].sort((a, b) => b.spent.usd - a.spent.usd || b.calls - a.calls);
}

export interface SuggestionSummary {
  id: string;
  intent: string;
  root: string;
  status: string;
  times: number;
  updatedAt: number;
  /** What Claude spent on these tasks so far, measured. */
  spent: Money | null;
}

export function suggestions(ctx: Ctx): SuggestionSummary[] {
  const store = ctx.store();
  return store.suggestions().map((s: SuggestionRow) => {
    const eps = s.episodeIds
      .map((id) => store.episode(id))
      .filter((e): e is Episode => !!e && !e.baseline.estimated);
    return {
      id: s.id,
      intent: s.intent,
      root: s.root,
      status: s.status,
      times: s.episodeIds.length,
      updatedAt: s.updatedAt,
      spent: eps.length
        ? eps.reduce(
            (a, e) => ({
              tokens: a.tokens + totalTokens(e.baseline),
              usd: a.usd + (e.baseline.costUsd ?? 0),
            }),
            { tokens: 0, usd: 0 },
          )
        : null,
    };
  });
}

export interface Settings {
  capturePaused: boolean;
  home: string;
  dataBytes: number;
  builtins: { name: string; on: boolean }[];
  triggers: { id: string; event: string; script: string }[];
  reflexignore: boolean;
  pricesAsOf: string;
}

export function settings(ctx: Ctx): Settings {
  const p = homePaths(ctx.env);
  const s = builtinSettings(ctx.env);
  const size = (f: string) => {
    try {
      return statSync(f).size;
    } catch {
      return 0;
    }
  };
  const dir = (d: string) => {
    try {
      return readdirSync(d).reduce((a, f) => a + size(join(d, f)), 0);
    } catch {
      return 0;
    }
  };
  return {
    capturePaused: existsSync(p.pausedFlag),
    home: p.root,
    dataBytes: size(p.db) + dir(p.journal) + dir(p.runs),
    builtins: listBuiltins(ctx.env).map((b) => ({ name: b.name, on: builtinEnabled(b.name, s) })),
    triggers: readTriggers(findRepoRoot(ctx.cwd)).map((t) => ({
      id: t.id,
      event: t.event,
      script: t.script,
    })),
    reflexignore: existsSync(join(ctx.cwd, '.reflexignore')),
    pricesAsOf: PRICES_AS_OF,
  };
}
