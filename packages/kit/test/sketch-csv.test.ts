import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CsvParser,
  formatProfile,
  looksLikeHeader,
  parseCsv,
  profileCsv,
  sniffDelimiter,
  typeOf,
} from '../src/csv.ts';
import {
  DistinctCounter,
  HyperLogLog,
  murmur3,
  Reservoir,
  RunningStats,
  TopValues,
} from '../src/sketch.ts';

describe('sketches', () => {
  it('murmur3 matches reference values', () => {
    expect(murmur3('', 0)).toBe(0);
    expect(murmur3('', 1)).toBe(0x514e28b7);
  });

  it('HyperLogLog is within 3% at 200k distinct values', () => {
    const h = new HyperLogLog();
    for (let i = 0; i < 200_000; i++) h.add(`k${i}`);
    expect(Math.abs(h.estimate() - 200_000) / 200_000).toBeLessThan(0.03);
    const small = new HyperLogLog();
    for (let i = 0; i < 100; i++) small.add(`x${i % 37}`);
    expect(Math.abs(small.estimate() - 37)).toBeLessThanOrEqual(1);
  });

  it('distinct counts are exact until the limit', () => {
    const d = new DistinctCounter(10);
    for (const x of 'abcabc') d.add(x);
    expect([d.count(), d.isExact]).toEqual([3, true]);
    for (let i = 0; i < 20; i++) d.add(`v${i}`);
    expect(d.isExact).toBe(false);
  });

  it('Space-Saving keeps heavy hitters with bounded error (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(300), { minLength: 1, maxLength: 3000 }), (xs) => {
        const t = new TopValues(16, 20);
        const exact = new Map<string, number>();
        for (const x of xs) {
          const k = String(x % 7 === 0 ? 0 : x);
          t.add(k);
          exact.set(k, (exact.get(k) ?? 0) + 1);
        }
        for (const { value, count, error } of t.top(16)) {
          const real = exact.get(value) ?? 0;
          expect(count).toBeGreaterThanOrEqual(real);
          expect(count - error).toBeLessThanOrEqual(real);
        }
        // Any value more frequent than n/k must be listed.
        const n = xs.length;
        const listed = new Set(t.top(16).map((v) => v.value));
        for (const [k, c] of exact) if (c > n / 16) expect(listed.has(k)).toBe(true);
      }),
    );
  });

  it('Welford matches the two-pass formulas', () => {
    const xs = [2, 4, 4, 4, 5, 5, 7, 9];
    const s = new RunningStats();
    for (const x of xs) s.add(x);
    expect(s.mean).toBe(5);
    expect(s.stddev()).toBeCloseTo(Math.sqrt(32 / 7));
    expect([s.min, s.max, s.sum]).toEqual([2, 9, 40]);
  });

  it('reservoir quantiles are exact while small and repeatable when sampled', () => {
    const r = new Reservoir(100);
    for (let i = 1; i <= 99; i++) r.add(i);
    expect(r.quantiles([0, 0.5, 1])).toEqual([1, 50, 99]);
    const a = new Reservoir(50, 7);
    const b = new Reservoir(50, 7);
    for (let i = 0; i < 5000; i++) {
      a.add(i);
      b.add(i);
    }
    expect(a.quantiles([0.5])).toEqual(b.quantiles([0.5]));
    expect(a.isExact).toBe(false);
  });
});

describe('CSV parsing', () => {
  it('handles quotes, escaped quotes, newlines in fields, CRLF and BOM', () => {
    expect(parseCsv('﻿a,"b ""q""",c\r\n1,"line1\nline2",3\r\n"",x,\n')).toEqual([
      ['a', 'b "q"', 'c'],
      ['1', 'line1\nline2', '3'],
      ['', 'x', ''],
    ]);
  });

  it('parses the same rows however the text is chunked (property)', () => {
    const cell = fc.string({ unit: fc.constantFrom('a', 'b', ',', '"', '\n', ' ', '1') });
    fc.assert(
      fc.property(
        fc.array(fc.array(cell, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 6 }),
        fc.array(fc.nat(50), { maxLength: 6 }),
        (rows, cuts) => {
          const quote = (c: string) =>
            /[,"\n\r]/.test(c) || c === '' ? `"${c.replace(/"/g, '""')}"` : c;
          const text = `${rows.map((r) => r.map(quote).join(',')).join('\n')}\n`;
          const p = new CsvParser(',');
          const out: string[][] = [];
          let pos = 0;
          for (const c of [...cuts].sort((a, b) => a - b)) {
            const at = Math.min(text.length, c);
            if (at <= pos) continue;
            p.push(text.slice(pos, at), out);
            pos = at;
          }
          p.push(text.slice(pos), out);
          p.end(out);
          expect(out).toEqual(rows);
        },
      ),
    );
  });

  it('sniffs delimiters and headers', () => {
    expect(sniffDelimiter('a;b;c\n1;2;3\n4;5;6\n')).toBe(';');
    expect(sniffDelimiter('a\tb\n1,5\t2\n')).toBe('\t');
    expect(sniffDelimiter('name,age\n"Smith, J",40\n')).toBe(',');
    expect(
      looksLikeHeader(
        ['name', 'age'],
        [
          ['a', '1'],
          ['b', '2'],
        ],
      ),
    ).toBe(true);
    expect(looksLikeHeader(['1', '2'], [['3', '4']])).toBe(false);
    expect(
      looksLikeHeader(
        ['city', 'country'],
        [
          ['Paris', 'France'],
          ['Lima', 'Peru'],
        ],
      ),
    ).toBe(true);
  });

  it('types values', () => {
    expect(
      [
        '42',
        '1,234',
        '-3.5e2',
        '$1,200.50',
        '12%',
        'true',
        '2026-01-02',
        '31/12/2026',
        '007',
        'N/A',
        'hello',
      ].map((v) => typeOf(v).type),
    ).toEqual([
      'integer',
      'integer',
      'number',
      'number',
      'number',
      'boolean',
      'date',
      'date',
      'string',
      'empty',
      'string',
    ]);
  });
});

describe('CSV profile', () => {
  const text = [
    'id,name,amount,joined,active,notes',
    '1,Ann,10.5,2026-01-01,true,',
    '2,Bob,20,2026-02-01,false,',
    '3,Cy,oops,2026-03-01,true,',
    '4,Ann,40,2026-04-01,true,',
    '4,Ann,40,2026-04-01,true,',
    '5,Di,50',
  ].join('\n');

  it('profiles columns and flags problems', () => {
    const p = profileCsv(text);
    expect(p.header).toBe(true);
    expect(p.rows).toBe(6);
    expect(p.ragged).toBe(1);
    expect(p.duplicates).toBe(1);
    const col = (n: string) => p.columns.find((c) => c.name === n)!;
    expect(col('id').type()).toBe('integer');
    expect(col('amount').type()).toBe('string');
    expect(col('joined').type()).toBe('date');
    expect(col('active').type()).toBe('boolean');
    expect(col('notes').type()).toBe('empty');
    expect(col('name').top.top(1)[0]).toEqual({ value: 'Ann', count: 3, error: 0 });
    const report = formatProfile(p, 'people.csv');
    expect(report).toContain('people.csv: 6 rows × 6 columns (comma-separated, with a header)');
    expect(report).toContain('notes: always empty');
    expect(report).toContain('1 duplicate row');
    expect(report).toMatch(/\| joined \| date \| \d+% \| 4 \| 2026-01-01 to 2026-04-01 \|/);
  });

  it('calls a mostly numeric column numeric and counts the strays', () => {
    const rows = ['v', ...Array.from({ length: 99 }, (_, i) => String(i)), 'n/a?'].join('\n');
    const p = profileCsv(rows);
    expect(p.columns[0]!.type()).toBe('integer');
    expect(p.columns[0]!.outliers()).toBe(1);
    expect(formatProfile(p)).toContain('v: 1 value that is not integer');
  });
});
