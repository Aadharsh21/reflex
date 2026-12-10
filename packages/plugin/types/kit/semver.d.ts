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
/** Parse `1.2.3`, `v1.2.3-beta.1+build.5`. Returns null for anything else. */
export declare function parseSemver(text: string): SemVer | null;
export declare function formatSemver(v: SemVer): string;
/** Precedence order (spec section 11): negative if a < b, 0 if equal, positive if a > b. */
export declare function compareSemver(a: SemVer, b: SemVer): number;
/**
 * The next version. With `pre` (e.g. "beta"), makes or advances a prerelease: 1.2.3 with a
 * minor bump gives 1.3.0-beta.0; 1.3.0-beta.0 again gives 1.3.0-beta.1. Without `pre`, a
 * prerelease is finished (1.3.0-beta.1 gives 1.3.0) when the bump does not go past it.
 */
export declare function bumpSemver(v: SemVer, bump: Bump, pre?: string): SemVer;
/**
 * Which bump a set of changes calls for. Before 1.0.0 a breaking change bumps the minor
 * version (the usual convention, and what standard-version does). Returns null when nothing
 * user-facing changed.
 */
export declare function inferBump(changes: {
    breaking: boolean;
    type: string | null;
}[], current: SemVer): Bump | null;
