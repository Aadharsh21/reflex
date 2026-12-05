import type { Action } from '@reflex/core/ir';
import { learnNext, numberedName } from './next.ts';

/**
 * Data-flow pruning. An action is useful when it changes state, or when something it produced
 * (a path, a version, an id) flows into a later useful action or into Claude's final answer.
 * Everything else is exploration and is left out of compiled scripts. Failed calls that were
 * retried successfully are marked `retried`; other failures are kept as `failed` (hints for
 * healing, never replayed).
 */

const COMMON = new Set(
  'the and for with this that from have has was were are not but you your all any can will done file files line lines src test tests true false null undefined error warning info debug ok yes no total found using used use run running ran build built new old json text type name value data path dir true main master origin head index default export import const let var function return async await package version'.split(
    ' ',
  ),
);

/** Distinctive tokens in a piece of text: paths, identifiers, versions, ids, numbers. */
export function salientTokens(text: string, max = 400): Set<string> {
  const out = new Set<string>();
  const re = /[A-Za-z0-9_][A-Za-z0-9_./@:+-]*[A-Za-z0-9_]/g;
  for (const m of text.matchAll(re)) {
    const t = m[0];
    if (t.length < 3 || COMMON.has(t.toLowerCase())) continue;
    const distinctive = /[0-9./_@:-]/.test(t) || /[a-z][A-Z]/.test(t) || t.length >= 6;
    if (!distinctive) continue;
    out.add(t);
    // `src/a.ts:12:` style locations also count as the bare path.
    for (const part of t.split(/[:@]/))
      if (part.length >= 3 && part !== t && /[./_]/.test(part)) out.add(part);
    if (out.size >= max) break;
  }
  return out;
}

function argText(a: Action): string {
  return JSON.stringify(a.args);
}

function pathOf(a: Action): string | undefined {
  return typeof a.args.path === 'string' ? a.args.path : undefined;
}

function changesState(a: Action): boolean {
  if (a.failed) return false;
  if (a.kind === 'write' || a.kind === 'edit') return true;
  return a.effect === 'local-write' || a.effect === 'external' || a.effect === 'unknown';
}

/** Rough identity of what an action targets, used to spot a failed attempt and its retry. */
function target(a: Action): string {
  if (a.kind === 'shell') {
    const cmds = (a.args.commands as { argv: string[] }[] | undefined) ?? [];
    const first = cmds[0]?.argv ?? [];
    return `shell:${first.slice(0, 2).join(' ')}`;
  }
  return `${a.tool}:${pathOf(a) ?? ''}`;
}

export interface PruneContext {
  prompts: string[];
  finalMessage?: string | undefined;
}

export function prune(actions: Action[], ctx: PruneContext): Action[] {
  const out = actions.map((a) => ({ ...a }));
  const fromPrompt = salientTokens(ctx.prompts.join('\n'));
  const final = ctx.finalMessage ?? '';

  // 1. Failures: retried later, or plain failures.
  out.forEach((a, i) => {
    if (a.pruned !== null || !a.failed) return;
    const t = target(a);
    const retried = out.slice(i + 1).some((b) => !b.failed && target(b) === t);
    a.pruned = retried ? 'retried' : 'failed';
  });

  // 2. Backward data flow over the rest.
  const useful = new Array<boolean>(out.length).fill(false);
  const sinks: string[] = [final];
  const sinkPaths = new Set<string>();
  /** Numbers of numbered files written later (`0003` of `migrations/0003_add_title.sql`). */
  const numbers = new Set<string>();
  for (let i = out.length - 1; i >= 0; i--) {
    const a = out[i]!;
    if (a.pruned !== null) continue;
    let keep = changesState(a);
    if (!keep) {
      const p = pathOf(a);
      if (p && (sinkPaths.has(p) || sinks.join('\n').includes(p))) keep = true;
    }
    if (!keep) {
      const sinkText = sinks.join('\n');
      for (const tok of salientTokens(a.result.output)) {
        if (fromPrompt.has(tok)) continue;
        if (sinkText.includes(tok)) {
          keep = true;
          break;
        }
      }
    }
    // A listing the next number of a later numbered file comes from (`ls migrations/`).
    if (!keep) keep = [...numbers].some((n) => learnNext(a.result.output, n) !== null);
    useful[i] = keep;
    if (keep) {
      if (a.kind === 'write' && typeof a.args.path === 'string') {
        const n = numberedName(a.args.path);
        if (n) numbers.add(n);
      }
      const text = argText(a);
      sinks.push(text);
      // `sed 's/acme-cli@1\.4\.0/...'` uses 1.4.0 too: count the unescaped form as well.
      // (argText is JSON, so each regex escape shows as two backslashes.)
      const plain = text.replace(/\\+(?=[^A-Za-z0-9\s\\])/g, '');
      if (plain !== text) sinks.push(plain);
      const p = pathOf(a);
      if (p) sinkPaths.add(p);
      for (const f of a.result.changedFiles) sinkPaths.add(f);
    } else {
      a.pruned = 'exploration';
    }
  }
  return out;
}
