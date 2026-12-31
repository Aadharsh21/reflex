import type { Action, Episode, RepoFingerprint } from '@reflex/core/ir';
import type { JournalLine } from '@reflex/core/journal';
import { normalizeToolCall } from './normalize.ts';
import { prune } from './prune.ts';

/**
 * Splits a session's journal into episodes (one task each).
 *
 * A new user prompt starts a new episode unless it reads as a follow-up to the current task:
 * it opens with a refinement cue ("also", "now run", "that failed", "try again"...), or it
 * restates the same task (high word overlap). "The same with 1.5.0" is the task again with
 * another value, so it starts a new episode with the request written out in full (ADR 0033). Intent shifts by embedding distance arrive with
 * the router's vectors in M6; until then lexical overlap stands in for it (ADR 0004).
 */

const FOLLOW_UP =
  /^(?:also|and|but|actually|wait|no\b|nope|instead|oops|hmm|ok(?:ay)?\b|great\b|thanks?\b|perfect\b|nice\b|cool\b|good\b|that\b|this\b|it\b|its\b|it's\b|they\b|those\b|these\b|try\b|again|retry|redo|undo|revert (?:that|it)|same\b|keep going|continue|go on|go ahead|yes\b|yep\b|yeah\b|sure\b|do it\b|do that\b|please (?:also|fix|retry|continue)|can you (?:also|fix (?:it|that)|try)|make (?:it|that|them)\b|change (?:it|that)\b|fix (?:it|that|this|those)\b|use \w+ instead|not\b|why\b|what about\b|and also)/i;

const STOP = new Set(
  'the a an to of and or in on for with is are be it this that my me i you please can could would should will just then now also do does did run make get set use from into at by as so we our your'.split(
    ' ',
  ),
);

function words(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

/** Jaccard overlap of content words. */
export function overlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let inter = 0;
  for (const w of x) if (y.has(w)) inter++;
  return inter / (x.size + y.size - inter);
}

/** "now X", "then X", "next X": a continuation only when X shares a word with the task. */
const SEQUENCE = /^(?:now|then|next|after that|afterwards)\b[\s,]*/i;
/** Verb with a pronoun object: "change it", "group them", "run that". */
const PRONOUN_OBJECT = /^[a-z]+ (?:it|them|that|this|those|these)\b/i;
const SAME_AGAIN = /\b(?:again|the same|same for|same thing|as before|like before)\b/i;

function isSuperset(prompt: string, first: string): boolean {
  const p = words(prompt);
  const f = words(first);
  if (f.size < 2) return false;
  for (const w of f) if (!p.has(w)) return false;
  return true;
}

/** "the same with 1.5.0", "now do the same thing for b.ts", "again with v2": what follows is new. */
const SAME_WITH =
  /^(?:(?:now|then|and|ok|okay|please|also|next|great|thanks|can you|could you)[,\s]+)*(?:(?:do|run|make|repeat)\s+)?(?:exactly\s+)?(?:(?:the\s+)?same(?:\s+(?:thing|task|again))?|(?:it|that)\s+again|again)\s+(?:with|for|but\s+(?:with|for)|using|to|on|in)\s+(.+)$/i;
const FILLER = new Set('the a an version file component please now too as well value'.split(' '));

type ValueShape = 'version' | 'date' | 'number' | 'url' | 'path' | 'name';

function valueShape(w: string): ValueShape | null {
  if (/^\d{4}-\d\d-\d\d$/.test(w)) return 'date';
  if (/^v?\d+(?:\.\d+)+(?:-[\w.]+)?$/i.test(w)) return 'version';
  if (/^\d+$/.test(w)) return 'number';
  if (/^https?:\/\//i.test(w)) return 'url';
  if (/^[\w@.-]*(?:[\\/][\w@.-]+)+$|^[\w-]+\.[a-z][a-z0-9]{0,4}$/i.test(w)) return 'path';
  if (/^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)*$/.test(w)) return 'name';
  return null;
}

const tokens = (s: string) =>
  s
    .split(/\s+/)
    .map((w) => w.replace(/^["'`(]+|["'`),;:!?]+$|\.+$/g, ''))
    .filter(Boolean);

/**
 * "the same with 1.5.0" after "bump the version to 1.4.0 and add a changelog entry" is that
 * request again with another value. Returns it written out in full ("bump the version to 1.5.0
 * and ..."), so the run counts as a repeat, or null when it is not clear which value changed.
 */
export function sameWithNewValue(prompt: string, first: string): string | null {
  const m = SAME_WITH.exec(prompt.trim());
  if (!m) return null;
  const known = words(first);
  const given = tokens(m[1]!);
  const fresh = given.filter((w) => valueShape(w) !== null);
  const rest = given.filter((w) => valueShape(w) === null).map((w) => w.toLowerCase());
  if (fresh.length !== 1 || rest.some((w) => !FILLER.has(w) && !known.has(w))) return null;
  const shape = valueShape(fresh[0]!);
  // The first word is capitalized because it starts the sentence, not because it is a name.
  const bare = (w: string) => (shape === 'version' ? w.replace(/^v/i, '') : w);
  const old = new Set(
    tokens(first)
      .filter((w, i) => valueShape(w) === shape && !(shape === 'name' && i === 0))
      .map(bare),
  );
  if (old.size !== 1) return null;
  const from = [...old][0]!;
  const to = bare(fresh[0]!);
  if (from === to) return null;
  const at = new RegExp(
    `(?<![A-Za-z0-9_.-]|(?<!v)v)(v?)${from.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![A-Za-z0-9_-]|\\.\\d)`,
    'g',
  );
  const full = first.replace(at, (_, v: string) => `${v}${to}`);
  return full === first ? null : full;
}

/** Should `prompt` continue the episode that started with `first`? */
export function isFollowUp(prompt: string, first: string, actionsSoFar: number): boolean {
  const p = prompt.trim();
  if (p === '') return true;
  if (actionsSoFar > 0 && sameWithNewValue(p, first) !== null) return false;
  if (FOLLOW_UP.test(p) || PRONOUN_OBJECT.test(p) || SAME_AGAIN.test(p)) return true;
  if (SEQUENCE.test(p)) return overlap(p.replace(SEQUENCE, ''), first) > 0;
  // Restating or refining the same task (a superset of its words). A restatement with a
  // different object ("scaffold a Card ..." after "scaffold a Button ...") is a new episode:
  // that is exactly the repeat Reflex wants to detect.
  if (overlap(p, first) >= 0.85 || isSuperset(p, first)) return true;
  // A one or two word reply right after a turn with no tool calls is usually an answer to a
  // question Claude asked ("staging", "minor"), not a new task.
  return actionsSoFar === 0 && p.split(/\s+/).length <= 2;
}

interface Draft {
  prompts: string[];
  head: string | null;
  lines: { line: JournalLine; startedIn: string }[];
  startedAt: number;
  endedAt: number;
  finalMessage?: string;
  stopped: boolean;
}

function sortLines(lines: JournalLine[]): JournalLine[] {
  return lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.ts - b.l.ts || a.i - b.i)
    .map((x) => x.l);
}

function outcomeOf(actions: Action[], stopped: boolean): Episode['outcome'] {
  const kept = actions.filter((a) => a.pruned === null || a.pruned === 'exploration');
  if (actions.length === 0) return stopped ? 'success' : 'unknown';
  const last = actions[actions.length - 1]!;
  if (last.failed && last.pruned !== 'retried') return 'failed';
  if (kept.some((a) => a.failed)) return 'partial';
  return stopped ? 'success' : 'unknown';
}

export interface SegmentOptions {
  root: string;
  markers?: string[];
}

/** Build episodes from one session's journal lines (any order; sorted by time here). */
export function segment(lines: JournalLine[], opts: SegmentOptions): Episode[] {
  const sorted = sortLines(lines);
  const session = sorted[0]?.session ?? 'unknown';
  let head: string | null = null;
  const drafts: Draft[] = [];
  let cur: Draft | null = null;
  // Claude's shell keeps its folder between commands, also into the next request. A line has the
  // folder after its command, so a command started in the folder of the line before it.
  let folder = '';

  const open = (prompt: string | null, ts: number): Draft => {
    const d: Draft = {
      prompts: prompt === null ? [] : [prompt],
      head,
      lines: [],
      startedAt: ts,
      endedAt: ts,
      stopped: false,
    };
    drafts.push(d);
    return d;
  };

  for (const line of sorted) {
    const startedIn = folder;
    folder = line.cwd;
    switch (line.event) {
      case 'session-start':
        if (typeof line.data.gitHead === 'string') head = line.data.gitHead;
        break;
      case 'user-prompt-submit': {
        const prompt = typeof line.data.prompt === 'string' ? line.data.prompt : '';
        const toolCalls = cur ? cur.lines.length : 0;
        if (cur && cur.prompts.length > 0 && isFollowUp(prompt, cur.prompts[0]!, toolCalls)) {
          cur.prompts.push(prompt);
          cur.stopped = false;
        } else {
          if (typeof line.data.gitHead === 'string') head = line.data.gitHead;
          const again =
            cur?.prompts[0] !== undefined ? sameWithNewValue(prompt, cur.prompts[0]) : null;
          cur = open(again ?? prompt, line.ts);
        }
        cur.endedAt = line.ts;
        break;
      }
      case 'post-tool-use':
      case 'post-tool-use-failure':
        cur ??= open(null, line.ts);
        cur.lines.push({ line, startedIn });
        cur.endedAt = line.ts;
        break;
      case 'stop':
        if (cur) {
          cur.stopped = true;
          cur.endedAt = line.ts;
          if (typeof line.data.lastAssistantMessage === 'string')
            cur.finalMessage = line.data.lastAssistantMessage;
        }
        break;
      case 'session-end':
        break;
    }
  }

  return drafts
    .filter((d) => d.prompts.length > 0 || d.lines.length > 0)
    .map((d, index) => {
      const raw = d.lines
        .map((l, i) => normalizeToolCall(l.line, opts.root, i, l.startedIn))
        .filter((a): a is Action => a !== null);
      const actions = prune(raw, { prompts: d.prompts, finalMessage: d.finalMessage });
      const ep: Episode = {
        id: `${session}#${index}`,
        sessionId: session,
        index,
        repo: {
          root: opts.root,
          head: d.head,
          markers: opts.markers ?? [],
        } satisfies RepoFingerprint,
        prompts: d.prompts,
        intent: d.prompts.join('\n'),
        actions,
        outcome: outcomeOf(actions, d.stopped),
        baseline: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          estimated: true,
        },
        startedAt: d.startedAt,
        endedAt: d.endedAt,
      };
      if (d.finalMessage !== undefined) ep.finalMessage = d.finalMessage;
      return ep;
    });
}
