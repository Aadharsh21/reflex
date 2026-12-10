/**
 * CSV profiling in one streaming pass: RFC 4180 parsing (quotes, doubled quotes, line breaks
 * inside quotes, CRLF, BOM), delimiter and header detection, per-column type inference and
 * statistics in fixed memory (see sketch.ts), so a file of any size gives a one-screen profile.
 */
import { DistinctCounter, Reservoir, RunningStats, TopValues } from './sketch.js';
/** Incremental CSV parser: feed text chunks, get complete rows. */
export declare class CsvParser {
    private field;
    private row;
    private quoted;
    /** Just saw a quote inside a quoted field (either an escape or the closing quote). */
    private quote;
    private started;
    private pendingCR;
    private readonly delimiter;
    constructor(delimiter?: string);
    /** Parse a chunk; returns the rows it completed. */
    push(chunk: string, rows?: string[][]): string[][];
    /** Finish: the last row if the text did not end with a newline. */
    end(rows?: string[][]): string[][];
}
export declare function parseCsv(text: string, delimiter?: string): string[][];
/** Pick the delimiter whose field counts are most consistent across the first rows. */
export declare function sniffDelimiter(sample: string, candidates?: string[]): string;
export type ValueType = 'empty' | 'boolean' | 'integer' | 'number' | 'date' | 'string';
export interface Typed {
    type: ValueType;
    num?: number;
    /** Milliseconds since the epoch for dates. */
    time?: number;
}
/** What a single cell holds. */
export declare function typeOf(raw: string): Typed;
export declare class ColumnProfile {
    readonly name: string;
    count: number;
    empty: number;
    readonly types: Record<ValueType, number>;
    readonly stats: RunningStats;
    readonly sample: Reservoir;
    readonly distinct: DistinctCounter;
    readonly top: TopValues;
    minLength: number;
    maxLength: number;
    minTime: number;
    maxTime: number;
    trues: number;
    constructor(name: string);
    add(raw: string): void;
    /** The column's type: the most specific one covering at least 95% of the non-empty values. */
    type(): ValueType;
    /** Values that do not fit the column's type (typos, stray text in a number column). */
    outliers(): number;
}
export interface CsvProfile {
    delimiter: string;
    header: boolean;
    rows: number;
    /** Rows whose field count differs from the header's. */
    ragged: number;
    /** Approximate number of rows that repeat an earlier row exactly. */
    duplicates: number;
    duplicatesExact: boolean;
    columns: ColumnProfile[];
}
/** Does the first row look like a header? (Strings above columns that hold other types.) */
export declare function looksLikeHeader(first: string[], rest: string[][]): boolean;
/** Profile builder: `push` text chunks in order, then `finish`. */
export declare class CsvProfiler {
    private parser;
    private delimiter;
    private buffered;
    private columns;
    private header;
    private rows;
    private ragged;
    private readonly rowDistinct;
    private width;
    private headerOverride;
    constructor(opts?: {
        delimiter?: string;
        header?: boolean;
    });
    push(chunk: string): void;
    private start;
    private pendingHead;
    private consume;
    private decideHeader;
    private addRow;
    finish(): CsvProfile;
}
export declare function profileCsv(text: string, opts?: {
    delimiter?: string;
    header?: boolean;
}): CsvProfile;
/** One-screen report: shape, then a table of columns, then notes worth acting on. */
export declare function formatProfile(p: CsvProfile, name?: string): string;
