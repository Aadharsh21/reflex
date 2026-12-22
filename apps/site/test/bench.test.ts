import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBenchmarks, percentFewer } from '../src/bench.ts';

const md = readFileSync(join(import.meta.dirname, '../../../docs/benchmarks.md'), 'utf8');

describe('the landing page numbers', () => {
  it('come out of the committed benchmarks report', () => {
    const b = parseBenchmarks(md);
    expect(b.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(b.tasks.length).toBeGreaterThan(0);
    expect(b.tasks.filter((t) => t.reflexTokens !== null)).toHaveLength(b.compiled);
    // The per-task rows are rounded medians, so they add up to the suite total within a token each.
    const claude = b.tasks.reduce((n, t) => n + t.claudeTokens, 0);
    expect(Math.abs(claude - b.claudeTokens)).toBeLessThanOrEqual(b.tasks.length);
    // A task with no script counts at Claude's full price.
    const reflex = b.tasks.reduce((n, t) => n + (t.reflexTokens ?? t.claudeTokens), 0);
    expect(Math.abs(reflex - b.reflexTokens)).toBeLessThanOrEqual(b.tasks.length);
    expect(b.compileTokens).toBeGreaterThan(0);
  });

  it('works on a report with Windows line endings', () => {
    expect(parseBenchmarks(md.replaceAll(/\r?\n/g, '\r\n'))).toEqual(parseBenchmarks(md));
  });

  it('rounds the saving down', () => {
    expect(percentFewer({ claudeTokens: 1000, reflexTokens: 101 })).toBe(89);
    // 84.99998% is 85.0% to a decimal, as the README says.
    expect(percentFewer({ claudeTokens: 991_025, reflexTokens: 148_654 })).toBe(85);
  });

  it('fails the build on a report it cannot read', () => {
    expect(() => parseBenchmarks('# nothing here')).toThrow(/could not find/);
  });
});
