import type { RunRow } from '@reflex/store';
import { describe, expect, it } from 'vitest';
import { nextStep } from '../src/next.ts';

let t = 0;
const run = (script: string, gapMin = 2, status = 'ok', mode = 'live'): RunRow => {
  t += gapMin * 60_000;
  return {
    id: `r${t}`,
    script,
    scope: 'project',
    mode,
    status,
    startedAt: t,
    endedAt: t + 1000,
    params: {},
    journal: '',
    error: null,
  };
};

describe('next-step suggestions (F8.3)', () => {
  it('suggests what usually follows, from a seeded history', () => {
    t = 0;
    const history = [
      run('build'),
      run('deploy'),
      run('build', 120),
      run('deploy'),
      run('build', 120),
      run('lint'),
      run('build', 120),
      run('deploy'),
      run('build', 120),
    ];
    expect(nextStep(history, { script: 'build', excludeRun: history.at(-1)!.id })).toEqual({
      script: 'deploy',
      count: 3,
      of: 4,
    });
  });

  it('needs enough evidence, ignores slow or failed or dry runs, and respects dismissals', () => {
    t = 0;
    const few = [run('build'), run('deploy'), run('build', 120), run('deploy')];
    expect(nextStep(few, { script: 'build' })).toBeNull();
    t = 0;
    const slow = [run('a'), run('b', 45), run('a', 120), run('b', 45), run('a', 120), run('b', 45)];
    expect(nextStep(slow, { script: 'a' })).toBeNull();
    t = 0;
    const dry = [
      run('a'),
      run('b', 2, 'ok', 'dry-run'),
      run('a', 120),
      run('b', 2, 'ok', 'dry-run'),
      run('a', 120),
      run('b', 2, 'ok', 'dry-run'),
    ];
    expect(nextStep(dry, { script: 'a' })).toBeNull();
    t = 0;
    const good = [run('a'), run('b'), run('a', 120), run('b'), run('a', 120), run('b')];
    expect(nextStep(good, { script: 'a' })?.script).toBe('b');
    expect(nextStep(good, { script: 'a' }, new Set(['a>b']))).toBeNull();
    // A follower must come before the script runs again.
    t = 0;
    const interleaved = [run('a'), run('a'), run('b'), run('a', 120), run('a'), run('b')];
    expect(nextStep(interleaved, { script: 'a' })).toBeNull();
  });
});
