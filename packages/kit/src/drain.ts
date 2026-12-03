/**
 * Log summaries with Drain (He, Zhu, Zheng and Lyu, "Drain: An Online Log Parsing Approach
 * with Fixed Depth Tree", ICWS 2017): every line is matched to a template like
 * `Connection to <IP> timed out after <NUM> ms` in a single pass, so a log of any size becomes
 * a short table of what happened, how often, and when.
 */

import { clip } from './text.ts';

export type Level = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'unknown';

const LEVELS: [RegExp, Level][] = [
  [/^(?:fatal|crit(?:ical)?|panic|emerg(?:ency)?|alert|severe)$/i, 'fatal'],
  [/^(?:err(?:or)?|e)$/i, 'error'],
  [/^(?:warn(?:ing)?|w)$/i, 'warn'],
  [/^(?:info|information|notice|i)$/i, 'info'],
  [/^(?:debug|dbg|d|fine)$/i, 'debug'],
  [/^(?:trace|verbose|finer|finest|v)$/i, 'trace'],
];

export function levelOf(word: string | number | undefined): Level {
  if (typeof word === 'number') {
    // pino/bunyan numeric levels
    if (word >= 60) return 'fatal';
    if (word >= 50) return 'error';
    if (word >= 40) return 'warn';
    if (word >= 30) return 'info';
    if (word >= 20) return 'debug';
    return 'trace';
  }
  if (!word) return 'unknown';
  for (const [re, l] of LEVELS) if (re.test(word)) return l;
  return 'unknown';
}

// Variable parts, masked before clustering so they never split a template.
const MASKS: [RegExp, string][] = [
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<TS>'],
  [/\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '<TIME>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>'],
  [/\bhttps?:\/\/[^\s"'<>]+/g, '<URL>'],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, '<EMAIL>'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<IP>'],
  [/\b0x[0-9a-f]+\b/gi, '<HEX>'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/gi, '<HEX>'],
  [/(?<![\w.])-?\d+(?:\.\d+)?(?:ms|s|m|h|kb|mb|gb|b|%)?\b/gi, '<NUM>'],
];

export function mask(message: string): string {
  let m = message;
  for (const [re, token] of MASKS) m = m.replace(re, token);
  return m;
}

export interface LogEntry {
  /** The line as written (first line for multi-line entries). */
  raw: string;
  message: string;
  level: Level;
  time: number | null;
  /** Continuation lines (stack traces) attached to this entry. */
  extra: number;
  firstExtra?: string;
}

const PREFIX_TIME =
  /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\]?\s*/;
const SYSLOG_TIME = /^([A-Z][a-z]{2}\s+\d{1,2}\s\d{2}:\d{2}:\d{2})\s+/;
const PREFIX_LEVEL =
  /^(?:\[\s*|<)?(FATAL|CRITICAL|CRIT|PANIC|SEVERE|ERROR|ERR|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE|VERBOSE|[EWIDV])(?:\s*\]|>)?(?:\s*[:|-]\s*|\s+)/i;

function parseTime(s: string): number | null {
  const t = Date.parse(s.replace(' ', 'T').replace(',', '.'));
  return Number.isNaN(t) ? null : t;
}

/** One log line → message, level and time. JSON lines use their own fields. */
export function parseLine(line: string): LogEntry {
  const trimmed = line.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const o = JSON.parse(trimmed) as Record<string, unknown>;
      const msg = o.msg ?? o.message ?? o.event ?? o.text ?? o.log;
      if (typeof msg === 'string') {
        const lv = (o.level ?? o.severity ?? o.lvl ?? o.levelname) as string | number | undefined;
        const ts = (o.time ?? o.timestamp ?? o.ts ?? o['@timestamp'] ?? o.date) as
          | string
          | number
          | undefined;
        const err = (o.err ?? o.error) as { message?: string } | string | undefined;
        const errText = typeof err === 'string' ? err : err?.message;
        return {
          raw: line,
          message: errText && !msg.includes(errText) ? `${msg}: ${errText}` : msg,
          level: levelOf(typeof lv === 'string' ? lv : typeof lv === 'number' ? lv : undefined),
          time:
            typeof ts === 'number'
              ? ts > 1e12
                ? ts
                : ts * 1000
              : typeof ts === 'string'
                ? parseTime(ts)
                : null,
          extra: 0,
        };
      }
    } catch {}
  }
  let rest = trimmed;
  let time: number | null = null;
  const t = PREFIX_TIME.exec(rest) ?? SYSLOG_TIME.exec(rest);
  if (t) {
    time = parseTime(t[1]!);
    rest = rest.slice(t[0].length);
  }
  let level: Level = 'unknown';
  const l = PREFIX_LEVEL.exec(rest);
  if (l) {
    level = levelOf(l[1]);
    rest = rest.slice(l[0].length);
  } else {
    // "level=error", "[app] ERROR:", "severity: warning" anywhere early in the line
    const kv = /\b(?:level|lvl|severity)[=:]\s*"?(\w+)/i.exec(rest.slice(0, 120));
    const word = /\b(FATAL|CRITICAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/.exec(rest.slice(0, 80));
    level = levelOf(kv?.[1] ?? word?.[1]);
  }
  return { raw: line, message: rest, level, time, extra: 0 };
}

/** Lines that continue the previous entry: stack frames, "Caused by", indented detail. */
function isContinuation(line: string): boolean {
  return (
    /^\s+\S/.test(line) ||
    /^(?:Caused by:|Traceback \(most recent|\.\.\. \d+ more|During handling of the above)/.test(
      line,
    ) ||
    /^\s*at\s+\S/.test(line) ||
    // A qualified exception name on its own line (Java, Kotlin, C#) belongs to the error above.
    /^(?:[a-z_][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error|Throwable)\b/.test(line)
  );
}

export interface Cluster {
  id: number;
  template: string[];
  count: number;
  levels: Partial<Record<Level, number>>;
  first: number | null;
  last: number | null;
  example: string;
  exampleExtra?: string;
  /** A few distinct values seen at each wildcard position. */
  values: Map<number, Set<string>>;
}

interface Node {
  children: Map<string, Node>;
  clusters: Cluster[];
}

export interface DrainOptions {
  /** Tree depth (prefix tokens used for routing = depth - 2). Default 4. */
  depth?: number;
  /** Share of equal tokens needed to join a cluster. Default 0.4. */
  similarity?: number;
  /** Children per tree node before tokens share a wildcard child. Default 100. */
  maxChildren?: number;
}

const WILD = '<*>';
const hasDigit = (s: string) => /\d/.test(s);

/** Online Drain clustering. Feed messages with `add`; read the templates with `clusters`. */
export class Drain {
  private readonly root: Node = { children: new Map(), clusters: [] };
  private readonly depth: number;
  private readonly st: number;
  private readonly maxChildren: number;
  private nextId = 1;
  readonly all: Cluster[] = [];

  constructor(opts: DrainOptions = {}) {
    this.depth = opts.depth ?? 4;
    this.st = opts.similarity ?? 0.4;
    this.maxChildren = opts.maxChildren ?? 100;
  }

  private tokens(message: string): string[] {
    return mask(message).split(/\s+/).filter(Boolean);
  }

  private leaf(tokens: string[]): Node {
    const lengthKey = String(tokens.length);
    let node: Node = this.root.children.get(lengthKey) ?? { children: new Map(), clusters: [] };
    this.root.children.set(lengthKey, node);
    const prefix = Math.min(this.depth - 2, tokens.length);
    for (let i = 0; i < prefix; i++) {
      const tok = tokens[i]!;
      // Tokens with digits vary too much to route on; they share the wildcard child.
      let key = hasDigit(tok) || tok.startsWith('<') ? WILD : tok;
      if (!node.children.has(key) && node.children.size >= this.maxChildren) key = WILD;
      let next = node.children.get(key);
      if (!next) {
        next = { children: new Map(), clusters: [] };
        node.children.set(key, next);
      }
      node = next;
    }
    return node;
  }

  private similarity(template: string[], tokens: string[]): number {
    let same = 0;
    for (let i = 0; i < template.length; i++)
      if (template[i] === tokens[i] && template[i] !== WILD) same++;
    return same / template.length;
  }

  /** Add one entry and return its cluster. */
  add(
    entry: Pick<LogEntry, 'message' | 'level' | 'time' | 'raw'> & { firstExtra?: string },
  ): Cluster {
    const tokens = this.tokens(entry.message);
    if (tokens.length === 0) tokens.push('<EMPTY>');
    const node = this.leaf(tokens);
    let best: Cluster | null = null;
    let bestSim = -1;
    for (const c of node.clusters) {
      const s = this.similarity(c.template, tokens);
      const wild = c.template.filter((t) => t === WILD).length;
      if (
        s > bestSim ||
        (s === bestSim && best && wild > best.template.filter((t) => t === WILD).length)
      ) {
        best = c;
        bestSim = s;
      }
    }
    let cluster: Cluster;
    if (best && bestSim >= this.st) {
      cluster = best;
      for (let i = 0; i < tokens.length; i++) {
        if (cluster.template[i] !== tokens[i] && cluster.template[i] !== WILD)
          cluster.template[i] = WILD;
      }
    } else {
      cluster = {
        id: this.nextId++,
        template: tokens,
        count: 0,
        levels: {},
        first: null,
        last: null,
        example: clip(entry.raw.trim(), 300),
        values: new Map(),
      };
      if (entry.firstExtra) cluster.exampleExtra = clip(entry.firstExtra.trim(), 200);
      node.clusters.push(cluster);
      this.all.push(cluster);
    }
    cluster.count++;
    cluster.levels[entry.level] = (cluster.levels[entry.level] ?? 0) + 1;
    if (entry.time !== null) {
      cluster.first = cluster.first === null ? entry.time : Math.min(cluster.first, entry.time);
      cluster.last = cluster.last === null ? entry.time : Math.max(cluster.last, entry.time);
    }
    // Sample values at wildcard positions from the original (unmasked) words when they line up.
    const words = entry.message.split(/\s+/).filter(Boolean);
    if (words.length === cluster.template.length) {
      cluster.template.forEach((t, i) => {
        if (t !== WILD && !t.startsWith('<')) return;
        const set = cluster.values.get(i) ?? new Set<string>();
        if (set.size < 5) set.add(clip(words[i]!, 40));
        cluster.values.set(i, set);
      });
    }
    return cluster;
  }
}

export interface LogSummary {
  lines: number;
  entries: number;
  levels: Partial<Record<Level, number>>;
  first: number | null;
  last: number | null;
  clusters: Cluster[];
}

/**
 * Summarize log text. `onLine` style streaming is available through `LogReader` for files
 * too large to hold in memory; this is the convenience form for strings.
 */
export function summarizeLog(text: string, opts: DrainOptions = {}): LogSummary {
  const reader = new LogReader(opts);
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) reader.push(line);
  return reader.finish();
}

/** Streaming reader: push lines in order, then `finish`. Memory grows with templates, not lines. */
export class LogReader {
  private readonly drain: Drain;
  private pending: LogEntry | null = null;
  private lines = 0;
  private entries = 0;
  private readonly levels: Partial<Record<Level, number>> = {};
  private first: number | null = null;
  private last: number | null = null;

  constructor(opts: DrainOptions = {}) {
    this.drain = new Drain(opts);
  }

  push(line: string): void {
    this.lines++;
    if (line.trim() === '') return;
    if (this.pending && isContinuation(line)) {
      this.pending.extra++;
      if (this.pending.extra === 1) this.pending.firstExtra = line;
      return;
    }
    this.flush();
    this.pending = parseLine(line);
  }

  private flush(): void {
    const e = this.pending;
    if (!e) return;
    this.pending = null;
    this.entries++;
    // An entry carrying a stack trace is an error even without a level word.
    const level =
      e.level === 'unknown' && e.extra > 0 && /error|exception|fail/i.test(e.message)
        ? 'error'
        : e.level;
    this.levels[level] = (this.levels[level] ?? 0) + 1;
    if (e.time !== null) {
      this.first = this.first === null ? e.time : Math.min(this.first, e.time);
      this.last = this.last === null ? e.time : Math.max(this.last, e.time);
    }
    this.drain.add({ ...e, level });
  }

  finish(): LogSummary {
    this.flush();
    return {
      lines: this.lines,
      entries: this.entries,
      levels: this.levels,
      first: this.first,
      last: this.last,
      clusters: [...this.drain.all],
    };
  }
}

const SEVERITY: Level[] = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'unknown'];

/** The worst level a cluster was seen at. */
export function worstLevel(c: Cluster): Level {
  return SEVERITY.find((l) => (c.levels[l] ?? 0) > 0) ?? 'unknown';
}

/** Clusters ordered for reading: worst level first, then most frequent. */
export function rankClusters(clusters: Cluster[]): Cluster[] {
  return [...clusters].sort(
    (a, b) =>
      SEVERITY.indexOf(worstLevel(a)) - SEVERITY.indexOf(worstLevel(b)) || b.count - a.count,
  );
}

export function templateText(c: Cluster): string {
  return c.template.join(' ');
}
