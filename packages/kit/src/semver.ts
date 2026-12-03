/** Semantic Versioning 2.0.0: parse, compare, bump, and infer the bump from commits. */

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  /** Dot-separated identifiers after `-`, e.g. ['beta', 2]. */
  prerelease: (string | number)[];
  /** Identifiers after `+`; ignored for precedence. */
  build: string[];
}

export type Bump = 'major' | 'minor' | 'patch';

const NUM = '0|[1-9]\\d*';
const ID = `(?:${NUM}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const SEMVER = new RegExp(
  `^v?(${NUM})\\.(${NUM})\\.(${NUM})(?:-(${ID}(?:\\.${ID})*))?(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$`,
);

/** Parse `1.2.3`, `v1.2.3-beta.1+build.5`. Returns null for anything else. */
export function parseSemver(text: string): SemVer | null {
  const m = SEMVER.exec(text.trim());
  if (!m) return null;
  const n = (s: string) => Number.parseInt(s, 10);
  const parts = [n(m[1]!), n(m[2]!), n(m[3]!)];
  if (parts.some((p) => !Number.isSafeInteger(p))) return null;
  return {
    major: parts[0]!,
    minor: parts[1]!,
    patch: parts[2]!,
    prerelease: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? n(p) : p)) : [],
    build: m[5] ? m[5].split('.') : [],
  };
}

export function formatSemver(v: SemVer): string {
  let s = `${v.major}.${v.minor}.${v.patch}`;
  if (v.prerelease.length) s += `-${v.prerelease.join('.')}`;
  if (v.build.length) s += `+${v.build.join('.')}`;
  return s;
}

/** Precedence order (spec section 11): negative if a < b, 0 if equal, positive if a > b. */
export function compareSemver(a: SemVer, b: SemVer): number {
  for (const k of ['major', 'minor', 'patch'] as const) if (a[k] !== b[k]) return a[k] - b[k];
  const pa = a.prerelease;
  const pb = b.prerelease;
  if (!pa.length || !pb.length) return pb.length - pa.length; // a release beats its prereleases
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x === 'number') return -1; // numeric identifiers sort before alphanumeric ones
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * The next version. With `pre` (e.g. "beta"), makes or advances a prerelease: 1.2.3 with a
 * minor bump gives 1.3.0-beta.0; 1.3.0-beta.0 again gives 1.3.0-beta.1. Without `pre`, a
 * prerelease is finished (1.3.0-beta.1 gives 1.3.0) when the bump does not go past it.
 */
export function bumpSemver(v: SemVer, bump: Bump, pre?: string): SemVer {
  const base = { major: v.major, minor: v.minor, patch: v.patch };
  const isPre = v.prerelease.length > 0;
  // Would finishing the current prerelease already be at least this big a step?
  const covers =
    isPre &&
    (bump === 'patch' ||
      (bump === 'minor' && v.patch === 0) ||
      (bump === 'major' && v.minor === 0 && v.patch === 0));
  let next = { ...base };
  if (!covers) {
    if (bump === 'major') next = { major: v.major + 1, minor: 0, patch: 0 };
    else if (bump === 'minor') next = { major: v.major, minor: v.minor + 1, patch: 0 };
    else next = { major: v.major, minor: v.minor, patch: v.patch + 1 };
  }
  if (!pre) return { ...next, prerelease: [], build: [] };
  const samePre = covers && v.prerelease[0] === pre && typeof v.prerelease[1] === 'number';
  const candidate: SemVer = {
    ...next,
    prerelease: samePre ? [pre, (v.prerelease[1] as number) + 1] : [pre, 0],
    build: [],
  };
  // A label that sorts before the current one (beta → alpha) cannot stay on this version.
  if (covers && compareSemver(candidate, v) <= 0)
    return bumpSemver({ ...v, prerelease: [], build: [] }, bump, pre);
  return candidate;
}

/**
 * Which bump a set of changes calls for. Before 1.0.0 a breaking change bumps the minor
 * version (the usual convention, and what standard-version does). Returns null when nothing
 * user-facing changed.
 */
export function inferBump(
  changes: { breaking: boolean; type: string | null }[],
  current: SemVer,
): Bump | null {
  let best: Bump | null = null;
  const rank = { patch: 1, minor: 2, major: 3 } as const;
  const raise = (b: Bump) => {
    if (!best || rank[b] > rank[best]) best = b;
  };
  for (const c of changes) {
    if (c.breaking) raise(current.major === 0 ? 'minor' : 'major');
    else if (c.type === 'feat') raise('minor');
    else if (c.type === 'fix' || c.type === 'perf' || c.type === 'revert' || c.type === null)
      raise('patch');
  }
  return best;
}
