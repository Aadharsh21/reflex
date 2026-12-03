/**
 * CSV profiling in one streaming pass: RFC 4180 parsing (quotes, doubled quotes, line breaks
 * inside quotes, CRLF, BOM), delimiter and header detection, per-column type inference and
 * statistics in fixed memory (see sketch.ts), so a file of any size gives a one-screen profile.
 */

import { DistinctCounter, Reservoir, RunningStats, TopValues } from './sketch.ts';
import { clip, formatNumber, markdownTable, plural } from './text.ts';

/** Incremental CSV parser: feed text chunks, get complete rows. */
export class CsvParser {
  private field = '';
  private row: string[] = [];
  private quoted = false;
  /** Just saw a quote inside a quoted field (either an escape or the closing quote). */
  private quote = false;
  private started = false;
  private pendingCR = false;
  private readonly delimiter: string;

  constructor(delimiter = ',') {
    this.delimiter = delimiter;
  }

  /** Parse a chunk; returns the rows it completed. */
  push(chunk: string, rows: string[][] = []): string[][] {
    let text = chunk;
    if (!this.started) {
      this.started = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    const d = this.delimiter;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (this.pendingCR) {
        this.pendingCR = false;
        if (c === '\n') continue;
      }
      if (this.quoted) {
        if (this.quote) {
          this.quote = false;
          if (c === '"') {
            this.field += '"';
            continue;
          }
          this.quoted = false; // the quote closed the field; fall through to handle `c`
        } else if (c === '"') {
          this.quote = true;
          continue;
        } else {
          this.field += c;
          continue;
        }
      }
      if (c === '"' && this.field === '') {
        this.quoted = true;
        continue;
      }
      if (c === d) {
        this.row.push(this.field);
        this.field = '';
      } else if (c === '\n' || c === '\r') {
        this.row.push(this.field);
        this.field = '';
        rows.push(this.row);
        this.row = [];
        if (c === '\r') this.pendingCR = true;
      } else this.field += c;
    }
    return rows;
  }

  /** Finish: the last row if the text did not end with a newline. */
  end(rows: string[][] = []): string[][] {
    if (this.quote) {
      this.quote = false;
      this.quoted = false;
    }
    if (this.field !== '' || this.row.length > 0 || this.quoted) {
      this.row.push(this.field);
      rows.push(this.row);
    }
    this.field = '';
    this.row = [];
    this.quoted = false;
    return rows;
  }
}

export function parseCsv(text: string, delimiter = ','): string[][] {
  const p = new CsvParser(delimiter);
  const rows = p.push(text);
  p.end(rows);
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

/** Pick the delimiter whose field counts are most consistent across the first rows. */
export function sniffDelimiter(sample: string, candidates = [',', ';', '\t', '|']): string {
  let best = ',';
  let bestScore = -1;
  for (const d of candidates) {
    const rows = parseCsv(sample, d).slice(0, 50);
    if (rows.length === 0) continue;
    // A truncated sample may end mid-row; ignore the last row.
    const counted = rows.length > 2 ? rows.slice(0, -1) : rows;
    const counts = new Map<number, number>();
    for (const r of counted) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    const [mode, freq] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]!;
    if (mode < 2) continue;
    const score = (freq / counted.length) * Math.log2(mode + 1);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

export type ValueType = 'empty' | 'boolean' | 'integer' | 'number' | 'date' | 'string';

const NULLS = new Set(['', 'na', 'n/a', 'null', 'none', 'nan', 'nil', '-', '#n/a', 'undefined']);
const BOOLS = new Set(['true', 'false', 'yes', 'no', 't', 'f', 'y', 'n']);
const INT = /^[+-]?\d+$/;
const INT_GROUPED = /^[+-]?\d{1,3}(?:,\d{3})+$/;
const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const CURRENCY =
  /^[+-]?[$€£¥₹]\s?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s?[$€£¥₹]$/;
const PERCENT = /^[+-]?(?:\d+\.?\d*|\.\d+)\s?%$/;
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const SLASH_DATE = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/;

export interface Typed {
  type: ValueType;
  num?: number;
  /** Milliseconds since the epoch for dates. */
  time?: number;
}

/** What a single cell holds. */
export function typeOf(raw: string): Typed {
  const v = raw.trim();
  if (NULLS.has(v.toLowerCase())) return { type: 'empty' };
  if (INT.test(v) && v.replace(/^[+-]/, '').length <= 15) {
    // Leading zeros mean an identifier (zip codes, phone numbers), not a number.
    if (/^[+-]?0\d/.test(v)) return { type: 'string' };
    return { type: 'integer', num: Number(v) };
  }
  if (INT_GROUPED.test(v)) return { type: 'integer', num: Number(v.replace(/,/g, '')) };
  if (NUM.test(v)) return { type: 'number', num: Number(v) };
  if (CURRENCY.test(v)) return { type: 'number', num: Number(v.replace(/[^\d.+-]/g, '')) };
  if (PERCENT.test(v)) return { type: 'number', num: Number(v.replace(/[%\s]/g, '')) };
  if (BOOLS.has(v.toLowerCase())) return { type: 'boolean' };
  if (ISO_DATE.test(v)) {
    const t = Date.parse(v.length === 10 ? `${v}T00:00:00Z` : v.replace(' ', 'T'));
    if (!Number.isNaN(t)) return { type: 'date', time: t };
  }
  const s = SLASH_DATE.exec(v);
  if (s) {
    const a = Number(s[1]);
    const b = Number(s[2]);
    // Day-first or month-first, whichever is a valid date (month-first when both are).
    const [month, day] = a <= 12 ? [a, b] : [b, a];
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { type: 'date', time: Date.UTC(Number(s[3]), month - 1, day) };
    }
  }
  return { type: 'string' };
}

export class ColumnProfile {
  readonly name: string;
  count = 0;
  empty = 0;
  readonly types: Record<ValueType, number> = {
    empty: 0,
    boolean: 0,
    integer: 0,
    number: 0,
    date: 0,
    string: 0,
  };
  readonly stats = new RunningStats();
  readonly sample = new Reservoir(10_000);
  readonly distinct = new DistinctCounter();
  readonly top = new TopValues();
  minLength = Number.POSITIVE_INFINITY;
  maxLength = 0;
  minTime = Number.POSITIVE_INFINITY;
  maxTime = Number.NEGATIVE_INFINITY;
  trues = 0;

  constructor(name: string) {
    this.name = name;
  }

  add(raw: string): void {
    this.count++;
    const t = typeOf(raw);
    this.types[t.type]++;
    if (t.type === 'empty') {
      this.empty++;
      return;
    }
    const v = raw.trim();
    this.distinct.add(v);
    this.top.add(v);
    this.minLength = Math.min(this.minLength, v.length);
    this.maxLength = Math.max(this.maxLength, v.length);
    if (t.num !== undefined && Number.isFinite(t.num)) {
      this.stats.add(t.num);
      this.sample.add(t.num);
    }
    if (t.time !== undefined) {
      this.minTime = Math.min(this.minTime, t.time);
      this.maxTime = Math.max(this.maxTime, t.time);
    }
    if (t.type === 'boolean' && /^(?:true|yes|t|y)$/i.test(v)) this.trues++;
  }

  /** The column's type: the most specific one covering at least 95% of the non-empty values. */
  type(): ValueType {
    const filled = this.count - this.empty;
    if (filled === 0) return 'empty';
    const need = filled * 0.95;
    if (this.types.integer >= need) return 'integer';
    if (this.types.integer + this.types.number >= need) return 'number';
    if (this.types.boolean >= need) return 'boolean';
    if (this.types.date >= need) return 'date';
    return 'string';
  }

  /** Values that do not fit the column's type (typos, stray text in a number column). */
  outliers(): number {
    const t = this.type();
    const filled = this.count - this.empty;
    if (t === 'integer') return filled - this.types.integer;
    if (t === 'number') return filled - this.types.integer - this.types.number;
    if (t === 'boolean') return filled - this.types.boolean;
    if (t === 'date') return filled - this.types.date;
    return 0;
  }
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
export function looksLikeHeader(first: string[], rest: string[][]): boolean {
  if (first.length === 0) return false;
  const firstTypes = first.map((v) => typeOf(v).type);
  if (firstTypes.some((t) => t !== 'string')) return false;
  if (new Set(first.map((v) => v.trim().toLowerCase())).size !== first.length) return false;
  if (rest.length === 0) return true;
  // Some column below holds non-strings while its header cell is a string: a header.
  for (let c = 0; c < first.length; c++) {
    const below = rest.map((r) => typeOf(r[c] ?? '').type).filter((t) => t !== 'empty');
    if (below.length && below.filter((t) => t !== 'string').length / below.length > 0.8)
      return true;
  }
  // All strings everywhere: a header if its cells are shorter and never repeat below.
  const avg = (xs: string[]) => xs.reduce((a, x) => a + x.length, 0) / Math.max(1, xs.length);
  const seen = new Set(rest.flat().map((v) => v.trim().toLowerCase()));
  return (
    first.every((v) => !seen.has(v.trim().toLowerCase())) && avg(first) <= avg(rest.flat()) * 1.5
  );
}

/** Profile builder: `push` text chunks in order, then `finish`. */
export class CsvProfiler {
  private parser: CsvParser | null = null;
  private delimiter: string | null;
  private buffered = '';
  private columns: ColumnProfile[] = [];
  private header: boolean | null = null;
  private rows = 0;
  private ragged = 0;
  private readonly rowDistinct = new DistinctCounter(200_000);
  private width = 0;
  private headerOverride: boolean | undefined;

  constructor(opts: { delimiter?: string; header?: boolean } = {}) {
    this.delimiter = opts.delimiter ?? null;
    this.headerOverride = opts.header;
  }

  push(chunk: string): void {
    if (!this.parser) {
      this.buffered += chunk;
      if (this.buffered.length < 64 * 1024) return;
      this.start();
      return;
    }
    this.consume(this.parser.push(chunk));
  }

  private start(): void {
    const sample = this.buffered;
    this.buffered = '';
    this.delimiter ??= sniffDelimiter(sample.slice(0, 64 * 1024));
    this.parser = new CsvParser(this.delimiter);
    this.consume(this.parser.push(sample));
  }

  private pendingHead: string[][] = [];

  private consume(rows: string[][]): void {
    for (const r of rows) {
      if (r.length === 1 && r[0]!.trim() === '') continue;
      if (this.header === null) {
        this.pendingHead.push(r);
        if (this.pendingHead.length < 20) continue;
        this.decideHeader();
        continue;
      }
      this.addRow(r);
    }
  }

  private decideHeader(): void {
    const [first, ...rest] = this.pendingHead;
    if (!first) return;
    this.header = this.headerOverride ?? looksLikeHeader(first, rest);
    this.width = first.length;
    const names = this.header
      ? first.map((n, i) => n.trim() || `column ${i + 1}`)
      : first.map((_, i) => `column ${i + 1}`);
    this.columns = names.map((n) => new ColumnProfile(n));
    const body = this.header ? rest : this.pendingHead;
    this.pendingHead = [];
    for (const r of body) this.addRow(r);
  }

  private addRow(r: string[]): void {
    this.rows++;
    if (r.length !== this.width) this.ragged++;
    this.rowDistinct.add(r.join('\u0001'));
    for (let i = 0; i < this.columns.length; i++) this.columns[i]!.add(r[i] ?? '');
  }

  finish(): CsvProfile {
    if (!this.parser) this.start();
    this.consume(this.parser!.end());
    if (this.header === null) this.decideHeader();
    const distinct = this.rowDistinct.count();
    return {
      delimiter: this.delimiter ?? ',',
      header: this.header ?? false,
      rows: this.rows,
      ragged: this.ragged,
      duplicates: Math.max(0, this.rows - distinct),
      duplicatesExact: this.rowDistinct.isExact,
      columns: this.columns,
    };
  }
}

export function profileCsv(
  text: string,
  opts: { delimiter?: string; header?: boolean } = {},
): CsvProfile {
  const p = new CsvProfiler(opts);
  p.push(text);
  return p.finish();
}

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** One-screen report: shape, then a table of columns, then notes worth acting on. */
export function formatProfile(p: CsvProfile, name = 'file'): string {
  const delim = p.delimiter === '\t' ? 'tab' : p.delimiter === ',' ? 'comma' : `"${p.delimiter}"`;
  const out = [
    `${name}: ${formatNumber(p.rows)} rows × ${p.columns.length} columns (${delim}-separated${p.header ? ', with a header' : ', no header'})`,
    '',
  ];
  const rows = p.columns.map((c) => {
    const t = c.type();
    const filled = c.count - c.empty;
    const nullPct = c.count ? Math.round((c.empty / c.count) * 100) : 0;
    const distinct = `${c.distinct.isExact ? '' : '≈'}${formatNumber(c.distinct.count())}`;
    let summary = '';
    if ((t === 'integer' || t === 'number') && c.stats.count) {
      const [p50, p95] = c.sample.quantiles([0.5, 0.95]);
      const approx = c.sample.isExact ? '' : '≈';
      summary = `min ${formatNumber(c.stats.min)}, median ${approx}${formatNumber(p50!)}, p95 ${approx}${formatNumber(p95!)}, max ${formatNumber(c.stats.max)}, mean ${formatNumber(c.stats.mean)}`;
    } else if (t === 'date' && Number.isFinite(c.minTime)) {
      summary = `${iso(c.minTime)} to ${iso(c.maxTime)}`;
    } else if (t === 'boolean') {
      summary = `${Math.round((c.trues / Math.max(1, filled)) * 100)}% true`;
    } else if (filled) {
      const top = c.top
        .top(3)
        .map((x) => `${clip(x.value, 24)} (${c.top.isExact ? '' : '≈'}${formatNumber(x.count)})`);
      summary = `${c.distinct.count() === filled ? 'all distinct; ' : ''}top: ${top.join(', ')}`;
      if (c.maxLength > 40) summary += `; length ${c.minLength} to ${c.maxLength}`;
    }
    return [c.name, t, `${nullPct}%`, distinct, summary];
  });
  out.push(markdownTable(['column', 'type', 'empty', 'distinct', 'values'], rows));
  const notes: string[] = [];
  for (const c of p.columns) {
    const bad = c.outliers();
    if (bad > 0)
      notes.push(
        `${c.name}: ${plural(bad, 'value')} that ${bad === 1 ? 'is' : 'are'} not ${c.type()}`,
      );
    if (c.empty === c.count && c.count > 0) notes.push(`${c.name}: always empty`);
    else if (c.distinct.count() === 1 && c.count - c.empty > 1)
      notes.push(`${c.name}: the same value in every row`);
  }
  const keys = p.columns.filter(
    (c) => c.empty === 0 && c.distinct.isExact && c.distinct.count() === p.rows && p.rows > 1,
  );
  if (keys.length) notes.push(`Possible unique key: ${keys.map((k) => k.name).join(', ')}`);
  if (p.ragged)
    notes.push(`${plural(p.ragged, 'row')} with a different number of fields than the header`);
  if (p.duplicates)
    notes.push(`${p.duplicatesExact ? '' : '≈'}${plural(p.duplicates, 'duplicate row')}`);
  if (notes.length) out.push('', 'Notes:', ...notes.map((n) => `- ${n}`));
  return out.join('\n');
}
