import { describe, expect, it } from 'vitest';
import { cleanRoute, compactRecording, replay } from '../src/recording.ts';

describe('compactRecording', () => {
  it('keeps when each call started and what kind it was, and nothing else', () => {
    const r = compactRecording({
      startedAt: 1000,
      endedAt: 8700,
      actions: [
        { tool: 'Read', ts: 2399 },
        { tool: 'Edit', ts: 4863 },
        { tool: 'PowerShell', ts: 7297 },
      ],
    });
    expect(r).toEqual({
      seconds: 7.7,
      calls: [
        { at: 1.4, kind: 'read' },
        { at: 3.86, kind: 'write' },
        { at: 6.3, kind: 'run' },
      ],
    });
  });
});

describe('cleanRoute', () => {
  it('turns anything typed into a short route name', () => {
    expect(cleanRoute("/Order's list!")).toBe('orderslist');
    expect(cleanRoute('user-profile')).toBe('user-profile');
    expect(cleanRoute('a'.repeat(80))).toHaveLength(16);
    expect(cleanRoute('///')).toBe('');
  });
});

describe('replay', () => {
  it('marks only the route, even when its letters appear elsewhere in the line', () => {
    const marks = replay('e').flatMap((l) => l.adds?.match(/«.*?»/g) ?? []);
    expect(marks).toEqual(['«e»', '«e»', '«e»']);
  });

  it('puts the route everywhere the compiled script does', () => {
    const [source, test] = replay('orders');
    expect(source!.adds).toContain("path: '/«orders»'");
    expect(source!.adds).toContain("route: '«orders»'");
    expect(test!.adds).toContain('GET /«orders» answers');
  });
});
