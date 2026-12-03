import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  bumpSemver,
  compareSemver,
  formatSemver,
  inferBump,
  parseSemver,
  type SemVer,
} from '../src/semver.ts';

const v = (s: string) => parseSemver(s)!;

const arbVersion: fc.Arbitrary<SemVer> = fc.record({
  major: fc.nat(50),
  minor: fc.nat(50),
  patch: fc.nat(50),
  prerelease: fc.oneof(
    fc.constant([] as (string | number)[]),
    fc.array(fc.oneof(fc.nat(20), fc.constantFrom('alpha', 'beta', 'rc', 'x-1')), {
      minLength: 1,
      maxLength: 3,
    }),
  ),
  build: fc.constant([] as string[]),
});

describe('semver', () => {
  it('parses and formats', () => {
    expect(v('v1.2.3-beta.1+build.5')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', 1],
      build: ['build', '5'],
    });
    expect(formatSemver(v('1.2.3-beta.1+build.5'))).toBe('1.2.3-beta.1+build.5');
    for (const bad of ['1.2', '01.2.3', '1.2.3-', '1.2.3-01', 'x.y.z', '1.2.3.4'])
      expect(parseSemver(bad)).toBeNull();
  });

  it('orders by the spec (section 11 example list)', () => {
    const list = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
    ];
    for (let i = 0; i + 1 < list.length; i++)
      expect(compareSemver(v(list[i]!), v(list[i + 1]!))).toBeLessThan(0);
  });

  it('bumps, including prereleases', () => {
    const b = (s: string, t: 'major' | 'minor' | 'patch', pre?: string) =>
      formatSemver(bumpSemver(v(s), t, pre));
    expect(b('1.2.3', 'patch')).toBe('1.2.4');
    expect(b('1.2.3', 'minor')).toBe('1.3.0');
    expect(b('1.2.3', 'major')).toBe('2.0.0');
    expect(b('1.2.3', 'minor', 'beta')).toBe('1.3.0-beta.0');
    expect(b('1.3.0-beta.0', 'minor', 'beta')).toBe('1.3.0-beta.1');
    expect(b('1.3.0-beta.1', 'minor', 'rc')).toBe('1.3.0-rc.0');
    expect(b('1.3.0-beta.1', 'minor')).toBe('1.3.0');
    expect(b('1.2.3-beta.0', 'minor')).toBe('1.3.0');
    expect(b('2.0.0-rc.1', 'major')).toBe('2.0.0');
  });

  it('every bump moves forward (property)', () => {
    fc.assert(
      fc.property(
        arbVersion,
        fc.constantFrom('major', 'minor', 'patch'),
        fc.option(fc.constantFrom('alpha', 'beta', 'rc'), { nil: undefined }),
        (ver, t, pre) => {
          const next = bumpSemver(ver, t as 'major', pre);
          expect(compareSemver(next, ver)).toBeGreaterThan(0);
          expect(parseSemver(formatSemver(next))).toEqual(next);
        },
      ),
    );
  });

  it('compare is a total order consistent with formatting (property)', () => {
    fc.assert(
      fc.property(arbVersion, arbVersion, arbVersion, (a, b, c) => {
        expect(Math.sign(compareSemver(a, b))).toBe(-Math.sign(compareSemver(b, a)));
        if (compareSemver(a, b) <= 0 && compareSemver(b, c) <= 0)
          expect(compareSemver(a, c)).toBeLessThanOrEqual(0);
        expect(compareSemver(a, b) === 0).toBe(formatSemver(a) === formatSemver(b));
      }),
    );
  });

  it('infers the bump, minor for breaking changes before 1.0', () => {
    const c = (type: string | null, breaking = false) => ({ type, breaking });
    expect(inferBump([c('fix'), c('feat')], v('1.2.3'))).toBe('minor');
    expect(inferBump([c('fix'), c('feat', true)], v('1.2.3'))).toBe('major');
    expect(inferBump([c('feat', true)], v('0.4.0'))).toBe('minor');
    expect(inferBump([c('docs'), c('chore')], v('1.0.0'))).toBeNull();
    expect(inferBump([c(null)], v('1.0.0'))).toBe('patch');
  });
});
