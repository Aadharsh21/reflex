/** Hook events Reflex records. Names match the CLI argument given to the hook bundle. */
export const HOOK_EVENTS = [
  'session-start',
  'user-prompt-submit',
  'post-tool-use',
  'post-tool-use-failure',
  'stop',
  'session-end',
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export const JOURNAL_VERSION = 1;

/** One line of `~/.reflex/journal/<session>.jsonl`. Already redacted when written. */
export interface JournalLine {
  v: typeof JOURNAL_VERSION;
  /** Milliseconds since epoch, taken when the hook started. */
  ts: number;
  event: HookEvent;
  session: string;
  cwd: string;
  data: Record<string, unknown>;
}

/** A large string replaced by a digest at capture time. */
export interface TruncatedText {
  truncated: true;
  sha256: string;
  bytes: number;
  head: string;
  tail: string;
}

export function isTruncated(v: unknown): v is TruncatedText {
  return typeof v === 'object' && v !== null && (v as { truncated?: unknown }).truncated === true;
}

/** Text view of a captured value: the string itself, or head and tail of a truncated one. */
export function textOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (isTruncated(v)) return `${v.head}\n...\n${v.tail}`;
  if (v === undefined || v === null) return '';
  return JSON.stringify(v);
}
