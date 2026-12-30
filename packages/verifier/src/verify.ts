import { allCommands, argv, canonicalCommand, tryParseBash } from '@reflex/core/bash';
import { createdRef } from '@reflex/core/effects';
import { canonicalPowerShell, parsePowerShell } from '@reflex/core/powershell';
import type { DefinedReflex } from '@reflex/runtime';
import { type Cassette, type OpEvent, type RunResult, runScript } from '@reflex/runtime/runner';
import {
  type CreatedRefs,
  createSandbox,
  diffDigests,
  gitDigest,
  type Sandbox,
  treeDigest,
} from './sandbox.ts';

/**
 * Verifier v1 (ARCHITECTURE.md section 11). The recorded episode is replayed literally in one
 * sandbox (the reference) and the candidate script runs with the recorded parameters in a
 * second sandbox from the same start commit. Reads and local writes run for real; external,
 * unknown and network effects and AI holes replay the recording. The candidate passes only if
 * its effect trace and its final files both match the reference.
 */

export interface VerifyInput {
  candidate: DefinedReflex;
  /** The literal replay of the episode (no params, no holes). */
  reference: DefinedReflex;
  params: Record<string, unknown>;
  cassette: Cassette;
  root: string;
  head: string | null;
  /**
   * `same` (default): the script must do exactly what the recording did.
   * `extends` (for `rfx tweak`): it must still do all of it, in order, and may add steps and
   * files; additions are listed in `added`.
   * `outcome`: for a run that took other steps to the same result (real runs of one request
   * often do): the files, the commits and tags, and the external effects must match; the local
   * steps on the way may differ.
   */
  compare?: Compare;
}

export type Compare = 'same' | 'extends' | 'outcome';

export interface Verdict {
  status: 'verified' | 'rejected' | 'inconclusive';
  episodes: number;
  verifiedEpisodes: number;
  externalExecuted: number;
  durationMs: number;
  mismatches: string[];
  summary: string;
  sandbox: Sandbox['kind'];
  /** `extends` only: steps and files the script adds beyond the recording. */
  added?: string[];
}

const WRITE_OP = /^(?:write|append|prepend|edit|remove|mkdir) /;

/** The parts of a run that must match: commands and file changes, in order. */
export function effectTrace(ops: OpEvent[]): string[] {
  // Reads change nothing; what they produced is checked through the effects and files that
  // depend on it. A script may look at things the recording did not (or the reverse).
  return ops.flatMap((o) => {
    if (o.effect === 'read' || o.effect === 'pure') return [];
    if (o.kind === 'sh') return [`sh ${canonicalCommand(o.detail)}`];
    if (o.kind === 'ps') return [`ps ${canonicalPowerShell(o.detail)}`];
    if (o.kind === 'fs' && WRITE_OP.test(o.detail)) return [`fs ${o.detail}`];
    if (o.kind === 'http' && !/^(?:GET|HEAD|OPTIONS) /.test(o.detail)) return [`http ${o.detail}`];
    return [];
  });
}

function shown(sig: string): string {
  if (!sig.startsWith('sh ')) return sig;
  try {
    const items = JSON.parse(sig.slice(3)) as [boolean, { w?: string[] }[]][];
    return `sh ${items.map((i) => i[1].map((c) => (c.w ?? []).join(' ')).join(' | ')).join(' ; ')}`;
  } catch {
    return sig;
  }
}

export function compareTraces(expected: string[], actual: string[]): string[] {
  const out: string[] = [];
  const n = Math.max(expected.length, actual.length);
  for (let i = 0; i < n; i++) {
    if (expected[i] === actual[i]) continue;
    if (expected[i] === undefined) out.push(`extra step: ${shown(actual[i]!)}`);
    else if (actual[i] === undefined) out.push(`missing step: ${shown(expected[i]!)}`);
    else
      out.push(`step ${i + 1} differs: expected ${shown(expected[i]!)}, got ${shown(actual[i]!)}`);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * `expected` must appear in `actual` in order (a subsequence); everything else in `actual`
 * is an addition. Returns what is missing and what was added.
 */
export function extendsTrace(
  expected: string[],
  actual: string[],
): { missing: string[]; added: string[] } {
  const added: string[] = [];
  let i = 0;
  for (const a of actual) {
    if (i < expected.length && a === expected[i]) i++;
    else added.push(a);
  }
  return { missing: expected.slice(i), added };
}

/** Tags and branches the recorded commands create (`git tag x`, `git checkout -b x`, ...). */
export function refsCreatedBy(
  commands: (string | { command: string; shell?: 'bash' | 'powershell' })[],
): CreatedRefs {
  const out: CreatedRefs = { tags: [], branches: [] };
  for (const entry of commands) {
    const { command, shell } =
      typeof entry === 'string' ? { command: entry, shell: 'bash' } : entry;
    let argvs: string[][] = [];
    if (shell === 'powershell') {
      argvs =
        parsePowerShell(command)?.items.flatMap((i) =>
          i.commands.map((c) => c.words.map((w) => w.value)),
        ) ?? [];
    } else {
      const list = tryParseBash(command);
      argvs = list ? allCommands(list).map(argv) : [];
    }
    for (const a of argvs) {
      if (a[0] !== 'git') continue;
      const rest = a.slice(2);
      if (a[1] === 'tag' || a[1] === 'branch') {
        const name = createdRef(a[1], rest);
        if (name) (a[1] === 'tag' ? out.tags : out.branches).push(name);
      }
      const b = rest.findIndex((x) => x === '-b' || x === '-B' || x === '-c' || x === '-C');
      if ((a[1] === 'checkout' || a[1] === 'switch') && b >= 0 && rest[b + 1])
        out.branches.push(rest[b + 1]!);
    }
  }
  return out;
}

const externalRan = (r: RunResult) =>
  r.ops.filter((o) => (o.effect === 'external' || o.effect === 'unknown') && o.outcome === 'ran')
    .length;

export async function verify(input: VerifyInput): Promise<Verdict> {
  const t0 = performance.now();
  const created = refsCreatedBy(input.cassette.sh);
  const a = createSandbox(input.root, input.head, created);
  let b: Sandbox | null = null;
  try {
    b = createSandbox(input.root, input.head, created);
    const ref = await runScript(input.reference, {
      cwd: a.dir,
      mode: 'verify',
      cassette: input.cassette,
      confine: [input.root],
    });
    const finish = (
      status: Verdict['status'],
      mismatches: string[],
      external: number,
      verified: number,
    ): Verdict => {
      const ms = Math.round(performance.now() - t0);
      const head =
        status === 'verified'
          ? `verified ${verified}/1 episodes`
          : status === 'rejected'
            ? `rejected (${mismatches.length} mismatch${mismatches.length === 1 ? '' : 'es'})`
            : 'inconclusive';
      return {
        status,
        episodes: 1,
        verifiedEpisodes: verified,
        externalExecuted: external,
        durationMs: ms,
        mismatches,
        summary: `${head}, ${external} external effects executed, ${ms} ms`,
        sandbox: a.kind,
      };
    };
    const notRun = (o: OpEvent) =>
      `the run cannot be reproduced in the sandbox: \`${o.detail.slice(0, 120)}\` was replayed from its recording, not run (Reflex cannot tell what it does), so its result is unknown`;
    if (ref.status !== 'ok') {
      // A commit that finds nothing to commit after such a step fails because of that step.
      const cause = ref.ops.find((o) => o.outcome === 'replayed' && o.effect === 'unknown');
      if (cause) return finish('inconclusive', [notRun(cause)], externalRan(ref), 0);
      return finish(
        'inconclusive',
        [`the recorded steps do not replay from the start commit: ${ref.error ?? ref.status}`],
        externalRan(ref),
        0,
      );
    }
    // Comparing results needs the run's real result. A local step Reflex cannot read (an
    // unparsed PowerShell script, a network install) was replayed from its recording instead of
    // run, so its changes are missing from both sides, and "same result" would prove nothing.
    if (input.compare === 'outcome') {
      const unreproduced = ref.ops.find(
        (o) =>
          (o.kind === 'sh' || o.kind === 'ps') &&
          o.outcome === 'replayed' &&
          o.effect !== 'external',
      );
      if (unreproduced) return finish('inconclusive', [notRun(unreproduced)], externalRan(ref), 0);
    }
    const cand = await runScript(input.candidate, {
      cwd: b.dir,
      mode: 'verify',
      cassette: input.cassette,
      params: input.params,
      confine: [input.root],
    });
    const external = externalRan(ref) + externalRan(cand);
    const mismatches: string[] = [];
    if (cand.status !== 'ok') mismatches.push(`script ${cand.status}: ${cand.error ?? ''}`.trim());
    const files = diffDigests(treeDigest(a.dir), treeDigest(b.dir));
    let added: string[] | undefined;
    if (input.compare === 'extends') {
      const t = extendsTrace(effectTrace(ref.ops), effectTrace(cand.ops));
      mismatches.push(...t.missing.slice(0, 5).map((m) => `no longer does: ${shown(m)}`));
      mismatches.push(...files.filter((f) => !f.endsWith(' unexpected')).map((d) => `file ${d}`));
      added = [
        ...t.added.map(shown),
        ...files
          .filter((f) => f.endsWith(' unexpected'))
          .map((f) => `file ${f.replace(/ unexpected$/, '')}`),
      ];
    } else if (input.compare === 'outcome') {
      const outside = (ops: OpEvent[]) => effectTrace(ops.filter((o) => o.effect === 'external'));
      mismatches.push(...compareTraces(outside(ref.ops), outside(cand.ops)));
      mismatches.push(...files.map((d) => `file ${d}`));
      const ga = gitDigest(a.dir, input.head);
      const gb = gitDigest(b.dir, input.head);
      for (const g of ga) if (!gb.includes(g)) mismatches.push(`git: missing ${g}`);
      for (const g of gb) if (!ga.includes(g)) mismatches.push(`git: unexpected ${g}`);
    } else {
      mismatches.push(...compareTraces(effectTrace(ref.ops), effectTrace(cand.ops)));
      mismatches.push(...files.map((d) => `file ${d}`));
    }
    if (external > 0) mismatches.push(`${external} external effects executed (must be 0)`);
    const v =
      mismatches.length === 0
        ? finish('verified', [], external, 1)
        : finish('rejected', mismatches, external, 0);
    return added ? { ...v, added } : v;
  } finally {
    a.cleanup();
    b?.cleanup();
  }
}

export interface ClusterVerifyInput {
  candidate: DefinedReflex;
  root?: string;
  compare?: Compare;
  episodes: {
    reference: DefinedReflex;
    params: Record<string, unknown>;
    cassette: Cassette;
    root: string;
    head: string | null;
    /** Overrides `compare` for this run (`outcome` for a run that took other steps). */
    compare?: Compare;
  }[];
}

/**
 * Generalization check (ARCHITECTURE.md section 11 step 4): a script compiled from several
 * runs must reproduce every one of them, each with its own parameter values.
 */
export async function verifyAll(input: ClusterVerifyInput): Promise<Verdict> {
  const t0 = performance.now();
  const verdicts: Verdict[] = [];
  for (const e of input.episodes) {
    verdicts.push(
      await verify({
        candidate: input.candidate,
        reference: e.reference,
        params: e.params,
        cassette: e.cassette,
        root: e.root,
        head: e.head,
        ...((e.compare ?? input.compare) ? { compare: e.compare ?? input.compare } : {}),
      }),
    );
  }
  const ok = verdicts.filter((v) => v.status === 'verified').length;
  const external = verdicts.reduce((n, v) => n + v.externalExecuted, 0);
  const ms = Math.round(performance.now() - t0);
  const status: Verdict['status'] =
    ok === verdicts.length
      ? 'verified'
      : verdicts.some((v) => v.status === 'rejected')
        ? 'rejected'
        : 'inconclusive';
  const mismatches = verdicts.flatMap((v, i) => v.mismatches.map((m) => `run ${i + 1}: ${m}`));
  const word = status === 'verified' ? 'verified' : status;
  return {
    status,
    episodes: verdicts.length,
    verifiedEpisodes: ok,
    externalExecuted: external,
    durationMs: ms,
    mismatches,
    summary: `${word} ${ok}/${verdicts.length} episodes, ${external} external effects executed, ${ms} ms`,
    sandbox: verdicts[0]?.sandbox ?? 'copy',
    ...(input.compare === 'extends'
      ? { added: [...new Set(verdicts.flatMap((v) => v.added ?? []))] }
      : {}),
  };
}
