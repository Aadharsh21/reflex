// Turns eval results into docs/benchmarks.md and its chart (F10.2, F10.3). Every number here
// comes from the results file; nothing is typed in by hand.
import { type Results, type TaskResult, totalTokens } from './types.ts';

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export interface TaskRow {
  name: string;
  summary: string;
  kind: 'mechanical' | 'judgment';
  /** Claude doing the held-out variant from scratch (fresh run, or median of the recordings). */
  baselineTokens: number;
  baselineUsd: number;
  claudeOk: string;
  compiled: boolean;
  script?: string;
  verified?: string;
  compileTokens: number;
  compileCalls: number;
  reflexTokens: number;
  reflexUsd: number;
  reflexCalls: number;
  replayOk: boolean;
  routed: string | null;
  confirmed: boolean;
  /** Share of tokens saved on the held-out run; null when Reflex did not do the task. */
  reduction: number | null;
  /** Held-out runs it takes for the one-time compile cost to pay for itself. */
  breakEven: number | null;
  why: string;
}

export interface Summary {
  rows: TaskRow[];
  tasks: number;
  compiled: number;
  replayed: number;
  /** Median reduction over tasks Reflex did correctly (PLAN.md's metric). */
  medianReductionDone: number | null;
  /** Median over every task, counting a task Reflex did not do as 0% (Claude does it). */
  medianReductionAll: number;
  replayRate: number | null;
  wrongScript: number;
  zeroTokenRuns: number;
  claudeOkRate: number;
  baselineTotal: number;
  reflexTotal: number;
}

export function summarize(r: Results): Summary {
  const rows = r.tasks.filter((t) => t.done).map((t) => row(t, r.baseline));
  const done = rows.filter((x) => x.reduction !== null).map((x) => x.reduction!);
  const compiled = rows.filter((x) => x.compiled);
  const recs = r.tasks.flatMap((t) => t.recordings);
  return {
    rows,
    tasks: rows.length,
    compiled: compiled.length,
    replayed: rows.filter((x) => x.replayOk).length,
    medianReductionDone: done.length ? median(done) : null,
    medianReductionAll: median(rows.map((x) => x.reduction ?? 0)),
    replayRate: compiled.length
      ? compiled.filter((x) => x.replayOk).length / compiled.length
      : null,
    wrongScript: rows.filter((x) => x.routed !== null && x.script && x.routed !== x.script).length,
    zeroTokenRuns: rows.filter((x) => x.replayOk && x.reflexTokens === 0).length,
    claudeOkRate: recs.length ? recs.filter((x) => x.ok).length / recs.length : 0,
    baselineTotal: rows.reduce((a, x) => a + x.baselineTokens, 0),
    reflexTotal: rows.reduce((a, x) => a + (x.replayOk ? x.reflexTokens : x.baselineTokens), 0),
  };
}

function row(t: TaskResult, baseline: Results['baseline']): TaskRow {
  const recTokens = t.recordings.map((x) => totalTokens(x.tokens));
  const useFresh = baseline === 'fresh' && t.fresh;
  const baselineTokens = useFresh ? totalTokens(t.fresh!.tokens) : median(recTokens);
  const baselineUsd = useFresh ? t.fresh!.costUsd : median(t.recordings.map((x) => x.costUsd));
  const c = t.compile;
  const h = t.heldOut;
  const compiled = !!c && c.path !== 'none';
  const replayOk = !!h?.ok;
  const reflexTokens = h ? totalTokens(h.tokens) : 0;
  const compileTokens = c ? totalTokens(c.tokens) : 0;
  const reduction =
    replayOk && baselineTokens > 0 ? Math.max(0, 1 - reflexTokens / baselineTokens) : null;
  const saved = baselineTokens - reflexTokens;
  const breakEven = replayOk && saved > 0 ? Math.max(1, Math.ceil(compileTokens / saved)) : null;
  let why = '';
  if (!compiled) why = `not compiled: ${c?.note ?? 'no result'}`;
  else if (!h?.routed) why = h?.reason ?? 'held-out run did not start';
  else if (!replayOk) why = `held-out run wrong: ${h.reason ?? 'unknown'}`;
  else if (h.confirmed) why = 'ran after a one-word confirmation';
  return {
    name: t.name,
    summary: t.summary,
    kind: t.kind,
    baselineTokens,
    baselineUsd,
    claudeOk: `${t.recordings.filter((x) => x.ok).length}/${t.recordings.length}`,
    compiled,
    ...(c?.script ? { script: c.script } : {}),
    ...(c?.verified ? { verified: c.verified } : {}),
    compileTokens,
    compileCalls: c?.calls ?? 0,
    reflexTokens,
    reflexUsd: h?.costUsd ?? 0,
    reflexCalls: h?.calls ?? 0,
    replayOk,
    routed: h?.routed ?? null,
    confirmed: h?.confirmed ?? false,
    reduction,
    breakEven,
    why,
  };
}

const num = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (x: number | null) => (x === null ? 'n/a' : `${(100 * x).toFixed(1)}%`);
const usd = (x: number) => `$${x.toFixed(x < 0.01 && x > 0 ? 4 : 3)}`;
const mark = (ok: boolean) => (ok ? 'met' : 'missed');

export function renderMarkdown(r: Results, s: Summary, chartPath: string): string {
  const live = r.mode === 'live';
  const baselineNote =
    r.baseline === 'fresh'
      ? 'a fresh Claude Code run of the held-out variant'
      : 'the median of the two recorded Claude Code runs of the same task (other values)';
  const out: string[] = [];
  out.push('# Reflex benchmarks', '');
  out.push(
    '<!-- Generated by `pnpm eval:report` from eval/results/latest.json. Do not edit by hand. -->',
    '',
  );
  if (!live)
    out.push(
      '> **These are not real measurements.** This report was made with the offline stand-in for Claude (`--stand-in`), which only tests the harness. Run `pnpm eval --yes` for real numbers.',
      '',
    );
  if (!r.complete)
    out.push(
      `> **Partial run:** ${s.tasks} of the suite's tasks are finished. Run \`pnpm eval --yes\` again to resume.`,
      '',
    );
  out.push(
    `Measured ${r.updatedAt.slice(0, 10)} on ${r.platform}, Node ${r.node}, Claude Code ${r.claudeVersion}, model: ${r.model}.`,
    '',
    '## How it was measured',
    '',
    `Each task is a chore developers repeat with different values, in its own small fixture repository. Claude Code (\`claude -p\`, with the Reflex plugin recording) does it twice from scratch. Reflex compiles those two runs into a verified script. Then the third, held-out variant is typed as \`rfx <request>\` and checked automatically. Tokens are everything sent to and read from the model (input, output, cache reads and cache writes), from Claude Code's own usage report. Reflex's side counts every model call it made, through a meter on \`claude\`. The baseline for each held-out run is ${baselineNote}.`,
    '',
    '## Results',
    '',
    '| Metric | Result | Target |',
    '| --- | --- | --- |',
  );
  const reductionOk = (s.medianReductionDone ?? 0) >= 0.9;
  out.push(
    `| Token reduction, median over tasks Reflex did | ${pct(s.medianReductionDone)} | 90% or more (${mark(reductionOk)}) |`,
    `| Token reduction, median over all ${s.tasks} tasks (a task Reflex did not do counts as 0%) | ${pct(s.medianReductionAll)} | (no target; the honest whole-suite number) |`,
    `| Tokens for the held-out runs, whole suite | ${num(s.reflexTotal)} with Reflex vs ${num(s.baselineTotal)} with Claude alone | |`,
    `| Held-out runs done right, of compiled tasks | ${s.replayed}/${s.compiled} (${pct(s.replayRate)}) | 95% or more (${mark((s.replayRate ?? 0) >= 0.95)}) |`,
    `| Held-out runs with zero model tokens | ${s.zeroTokenRuns} | |`,
    `| Router ran the wrong script | ${s.wrongScript} | 0 |`,
    `| Claude Code's own success on the recordings | ${pct(s.claudeOkRate)} | |`,
  );
  const hooks = r.extras?.hooks;
  if (hooks)
    out.push(
      `| Capture hook p95 (in-process) | ${hooks.capturedP95Ms} ms | under 50 ms (${mark(hooks.capturedP95Ms < 50)}) |`,
      `| Routing hook p95 (in-process) | ${hooks.routingP95Ms} ms | under ${hooks.routeBudgetMs} ms (${mark(hooks.routingP95Ms < hooks.routeBudgetMs)}) |`,
    );
  const heal = r.extras?.healing;
  if (heal)
    out.push(
      `| Healing, injected-drift suite (\`pnpm eval:heal\`, ${heal.date.slice(0, 10)}, ${heal.platform}) | ${heal.healed}/${heal.cases} (${pct(heal.healed / heal.cases)}) | 70% or more (${mark(heal.healed / heal.cases >= 0.7)}) |`,
    );
  out.push('', `![Tokens per held-out run: Claude from scratch vs Reflex](${chartPath})`, '');
  out.push(
    '## Per task',
    '',
    '| Task | Claude from scratch (tokens) | Reflex (tokens) | Saved | Compiled | Held-out | Compile cost (tokens, calls) | Pays back after |',
    '| --- | ---: | ---: | ---: | --- | --- | ---: | ---: |',
  );
  for (const x of s.rows)
    out.push(
      `| \`${x.name}\`${x.kind === 'judgment' ? ' (judgment)' : ''} | ${num(x.baselineTokens)} (${usd(x.baselineUsd)}) | ${x.replayOk ? `${num(x.reflexTokens)} (${usd(x.reflexUsd)})` : 'n/a'} | ${pct(x.reduction)} | ${x.compiled ? `${x.script}, verified ${x.verified}` : 'no'} | ${x.replayOk ? `right${x.confirmed ? ' (after yes)' : ''}` : 'no'} | ${num(x.compileTokens)}, ${x.compileCalls} | ${x.breakEven === null ? 'n/a' : `${x.breakEven} run${x.breakEven === 1 ? '' : 's'}`} |`,
    );
  out.push('', '## Where Reflex does not help', '');
  const misses = s.rows.filter((x) => !x.replayOk || x.confirmed || x.kind === 'judgment');
  if (misses.length === 0) out.push('Every task in this run was compiled and replayed right.');
  for (const x of misses)
    out.push(
      `- \`${x.name}\`: ${x.why || (x.kind === 'judgment' ? 'judgment task; Reflex replayed it, check the details before trusting this' : '')}`,
    );
  out.push(
    '',
    'Structural limits, whatever this run says:',
    '',
    '- Tasks that need fresh judgment each time (a different bug, an open-ended review) are not repeats. Reflex refuses them or leaves them to Claude.',
    '- The first two times, Claude does the task at full cost; Reflex only saves from the third time on, after the one-time compile cost above.',
    '- When a held-out run fails, the developer is back to asking Claude, so that task saves nothing.',
    '',
    '## Reproduce',
    '',
    '```sh',
    'pnpm build',
    'pnpm eval            # prints the plan and how many Claude Code runs it will make',
    'pnpm eval --yes      # runs it; stops cleanly at a usage limit and resumes next time',
    'pnpm eval:report     # rebuilds this file from eval/results/latest.json',
    '```',
    '',
  );
  return out.join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Horizontal paired bars per task, Claude from scratch vs Reflex, one shared linear axis. */
export function renderChart(s: Summary): string {
  const rows = s.rows;
  const W = 760;
  const left = 170;
  const right = 90;
  const top = 64;
  const rowH = 30;
  const barH = 9;
  const H = top + rows.length * rowH + 40;
  const max = Math.max(1, ...rows.map((x) => x.baselineTokens));
  const step = niceStep(max);
  const axisMax = Math.ceil(max / step) * step;
  const x = (v: number) => left + ((W - left - right) * v) / axisMax;
  const blue = '#257de0';
  const orange = '#f47230';
  const ink = '#191919';
  const ink2 = '#666666';
  const grid = '#e6e6e6';
  const k = (v: number) =>
    v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `${Math.round(v)}`;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif" role="img" aria-labelledby="t d">`,
    '<title id="t">Tokens per held-out run: Claude from scratch vs Reflex</title>',
    `<desc id="d">For each task, the tokens Claude Code used to do it from scratch and the tokens Reflex used to replay it. The per-task table in benchmarks.md has the same numbers.</desc>`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/>`,
    `<text x="16" y="26" font-size="15" font-weight="600" fill="${ink}">Tokens per held-out run</text>`,
    `<rect x="${left}" y="38" width="10" height="10" rx="2" fill="${blue}"/><text x="${left + 16}" y="47" font-size="12" fill="${ink2}">Claude from scratch</text>`,
    `<rect x="${left + 150}" y="38" width="10" height="10" rx="2" fill="${orange}"/><text x="${left + 166}" y="47" font-size="12" fill="${ink2}">Reflex</text>`,
  );
  for (let v = 0; v <= axisMax; v += step) {
    const gx = x(v);
    parts.push(
      `<line x1="${gx}" y1="${top - 6}" x2="${gx}" y2="${H - 34}" stroke="${grid}" stroke-width="1"/>`,
      `<text x="${gx}" y="${H - 18}" font-size="11" fill="${ink2}" text-anchor="middle">${k(v)}</text>`,
    );
  }
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    parts.push(
      `<text x="${left - 10}" y="${y + barH + 6}" font-size="12" fill="${ink}" text-anchor="end">${esc(r.name)}</text>`,
    );
    const bw = Math.max(0, x(r.baselineTokens) - left);
    parts.push(
      `<path d="${bar(left, y, bw, barH)}" fill="${blue}"><title>${esc(r.name)}: Claude from scratch, ${num(r.baselineTokens)} tokens</title></path>`,
    );
    const ry = y + barH + 2;
    if (r.replayOk) {
      const rw = Math.max(0, x(r.reflexTokens) - left);
      if (rw > 0)
        parts.push(
          `<path d="${bar(left, ry, rw, barH)}" fill="${orange}"><title>${esc(r.name)}: Reflex, ${num(r.reflexTokens)} tokens</title></path>`,
        );
      parts.push(
        `<text x="${left + rw + 6}" y="${ry + barH - 1}" font-size="11" fill="${ink}">${r.reflexTokens === 0 ? '0 tokens' : k(r.reflexTokens)}</text>`,
      );
    } else {
      parts.push(
        `<text x="${left + 6}" y="${ry + barH - 1}" font-size="11" fill="${ink2}">Reflex did not run this one; Claude does it</text>`,
      );
    }
  });
  parts.push('</svg>', '');
  return parts.join('\n');
}

/** A bar with 4px rounding on the data end only; flat against the axis. */
function bar(x0: number, y: number, w: number, h: number): string {
  if (w <= 0) return '';
  const r = Math.min(4, w, h / 2);
  return `M${x0},${y} H${x0 + w - r} Q${x0 + w},${y} ${x0 + w},${y + r} V${y + h - r} Q${x0 + w},${y + h} ${x0 + w - r},${y + h} H${x0} Z`;
}

function niceStep(max: number): number {
  const raw = max / 5;
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}
