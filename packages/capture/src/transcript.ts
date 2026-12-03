import type { HookEvent } from '@reflex/core/journal';

/**
 * Reads a Claude Code session transcript (`~/.claude/projects/<project>/<session>.jsonl`) and
 * turns it into the same payloads the hooks would have sent, so past sessions go through the
 * exact capture path (redaction, `.reflexignore`, size limits) that live ones do.
 *
 * The transcript format is internal to Claude Code and changes between versions, so this
 * reader is deliberately forgiving: it uses only a few long-standing fields (`type`,
 * `message.content` blocks `text`, `tool_use`, `tool_result`, plus `toolUseResult`, `cwd`,
 * `sessionId`, `timestamp`, `isSidechain`, `isMeta`) and skips any line it does not
 * understand. Tested against Claude Code 2.1.332.
 */

export interface TranscriptEvent {
  event: HookEvent;
  /** Milliseconds since epoch, from the transcript line. */
  ts: number;
  payload: Record<string, unknown>;
}

export interface TranscriptRead {
  session: string | null;
  cwd: string | null;
  version: string | null;
  events: TranscriptEvent[];
  prompts: number;
  tools: number;
  /** Lines that were not JSON or had an unexpected shape. */
  skipped: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Text the user did not type: slash-command plumbing, hook output, interruptions, compaction. */
const NOT_A_PROMPT =
  /^\s*(<command-(name|message|args)>|<local-command-(stdout|stderr|caveat)>|<bash-(input|stdout|stderr)>|<system-reminder>|<user-prompt-submit-hook>|\[Request interrupted by user|Caveat: The messages below were generated)/;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is Obj => isObj(b) && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

function timeOf(line: Obj, fallback: number): number {
  const t = line.timestamp;
  if (typeof t === 'number') return t;
  if (typeof t === 'string') {
    const n = Date.parse(t);
    if (!Number.isNaN(n)) return n;
  }
  return fallback;
}

/** `path` is kept on the session so token usage can be read from it later. */
export function readTranscript(text: string, path?: string): TranscriptRead {
  const out: TranscriptRead = {
    session: null,
    cwd: null,
    version: null,
    events: [],
    prompts: 0,
    tools: 0,
    skipped: 0,
  };
  const pending = new Map<string, { name: string; input: unknown }>();
  const seenToolUse = new Set<string>();
  let lastTs = 0;
  let inTurn = false;
  let lastAssistant = '';
  let started = false;

  const base = () => ({ session_id: out.session ?? 'unknown-session', cwd: out.cwd ?? '' });
  const push = (event: HookEvent, ts: number, payload: Obj) =>
    out.events.push({ event, ts, payload: { ...base(), ...payload } });
  const endTurn = (ts: number) => {
    if (!inTurn) return;
    push('stop', ts, { last_assistant_message: lastAssistant });
    inTurn = false;
    lastAssistant = '';
  };

  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let line: unknown;
    try {
      line = JSON.parse(raw);
    } catch {
      out.skipped++;
      continue;
    }
    if (!isObj(line)) {
      out.skipped++;
      continue;
    }
    const type = line.type;
    if (type !== 'user' && type !== 'assistant') continue; // bookkeeping lines
    if (line.isSidechain === true) continue; // subagents run in their own context
    const msg = line.message;
    if (!isObj(msg)) {
      out.skipped++;
      continue;
    }
    out.session ??= str(line.sessionId) ?? null;
    out.version ??= str(line.version) ?? null;
    const cwd = str(line.cwd);
    if (cwd) out.cwd = cwd;
    const ts = timeOf(line, lastTs);
    lastTs = ts;
    if (!started && out.session && out.cwd) {
      push('session-start', ts, {
        source: 'transcript',
        ...(path ? { transcriptPath: path } : {}),
      });
      started = true;
    }

    if (type === 'assistant') {
      if (!Array.isArray(msg.content)) continue;
      for (const b of msg.content) {
        if (!isObj(b)) continue;
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim())
          lastAssistant = b.text;
        if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
          // Streaming writes the same block more than once in some versions.
          if (seenToolUse.has(b.id)) continue;
          seenToolUse.add(b.id);
          pending.set(b.id, { name: b.name, input: b.input ?? {} });
        }
      }
      continue;
    }

    // type === 'user': either something the person typed, or tool results.
    const content = msg.content;
    const results = Array.isArray(content)
      ? content.filter((b): b is Obj => isObj(b) && b.type === 'tool_result')
      : [];
    if (results.length > 0) {
      for (const r of results) {
        const id = str(r.tool_use_id);
        const use = id ? pending.get(id) : undefined;
        if (!id || !use) continue; // its tool_use was compacted away
        pending.delete(id);
        out.tools++;
        const common = { tool_name: use.name, tool_use_id: id, tool_input: use.input };
        // `toolUseResult` holds the structured result (and the full stdout) the hook would get.
        const structured = results.length === 1 ? line.toolUseResult : undefined;
        if (r.is_error === true) {
          push('post-tool-use-failure', ts, {
            ...common,
            error: textOf(r.content) || structured || null,
            is_interrupt: isObj(structured) && structured.interrupted === true,
          });
        } else {
          push('post-tool-use', ts, {
            ...common,
            tool_response: structured ?? textOf(r.content),
          });
        }
      }
      continue;
    }
    if (line.isMeta === true || line.isCompactSummary === true) continue;
    const prompt = textOf(content).trim();
    if (!prompt || NOT_A_PROMPT.test(prompt)) continue;
    endTurn(ts);
    out.prompts++;
    push('user-prompt-submit', ts, { prompt });
    inTurn = true;
  }
  endTurn(lastTs);
  if (started) push('session-end', lastTs, { reason: 'transcript' });
  return out;
}
