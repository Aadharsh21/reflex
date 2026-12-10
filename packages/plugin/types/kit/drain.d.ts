/**
 * Log summaries with Drain (He, Zhu, Zheng and Lyu, "Drain: An Online Log Parsing Approach
 * with Fixed Depth Tree", ICWS 2017): every line is matched to a template like
 * `Connection to <IP> timed out after <NUM> ms` in a single pass, so a log of any size becomes
 * a short table of what happened, how often, and when.
 */
export type Level = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'unknown';
export declare function levelOf(word: string | number | undefined): Level;
export declare function mask(message: string): string;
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
/** One log line → message, level and time. JSON lines use their own fields. */
export declare function parseLine(line: string): LogEntry;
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
export interface DrainOptions {
    /** Tree depth (prefix tokens used for routing = depth - 2). Default 4. */
    depth?: number;
    /** Share of equal tokens needed to join a cluster. Default 0.4. */
    similarity?: number;
    /** Children per tree node before tokens share a wildcard child. Default 100. */
    maxChildren?: number;
}
/** Online Drain clustering. Feed messages with `add`; read the templates with `clusters`. */
export declare class Drain {
    private readonly root;
    private readonly depth;
    private readonly st;
    private readonly maxChildren;
    private nextId;
    readonly all: Cluster[];
    constructor(opts?: DrainOptions);
    private tokens;
    private leaf;
    private similarity;
    /** Add one entry and return its cluster. */
    add(entry: Pick<LogEntry, 'message' | 'level' | 'time' | 'raw'> & {
        firstExtra?: string;
    }): Cluster;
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
export declare function summarizeLog(text: string, opts?: DrainOptions): LogSummary;
/** Streaming reader: push lines in order, then `finish`. Memory grows with templates, not lines. */
export declare class LogReader {
    private readonly drain;
    private pending;
    private lines;
    private entries;
    private readonly levels;
    private first;
    private last;
    constructor(opts?: DrainOptions);
    push(line: string): void;
    private flush;
    finish(): LogSummary;
}
/** The worst level a cluster was seen at. */
export declare function worstLevel(c: Cluster): Level;
/** Clusters ordered for reading: worst level first, then most frequent. */
export declare function rankClusters(clusters: Cluster[]): Cluster[];
export declare function templateText(c: Cluster): string;
