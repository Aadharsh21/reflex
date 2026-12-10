/**
 * Conventional Commits 1.0.0: parse commit messages, cancel reverted pairs, and group the rest
 * into changelog sections in the dialect a project already uses.
 */
export interface RawCommit {
    hash: string;
    subject: string;
    body?: string;
    date?: string;
    author?: string;
}
export interface Commit extends RawCommit {
    /** `feat`, `fix`, ... (lowercase); null for a message that does not follow the convention. */
    type: string | null;
    scope: string | null;
    breaking: boolean;
    /** What the breaking change note says (the footer, or the description for `!`). */
    breakingNote: string | null;
    description: string;
    footers: {
        token: string;
        value: string;
    }[];
    /** Issue and pull request numbers mentioned (`#12`, `Closes #12`). */
    refs: string[];
    /** For a revert: the hash and/or header of the commit it undoes. */
    reverts: {
        hash?: string;
        header?: string;
    } | null;
}
export declare function parseCommit(raw: RawCommit): Commit;
/** Commits that are housekeeping no reader of a changelog wants to see. */
export declare function isNoise(c: Commit): boolean;
/** "chore(release): 1.2.0", "release: v1.2.0", "v1.2.0", "Bump version to 1.2.0", "1.2.0". */
export declare function isReleaseCommit(c: {
    subject: string;
    type?: string | null;
    scope?: string | null;
}): boolean;
/**
 * Drop each revert together with the commit it undoes, when both are in the list. Newest
 * reverts go first, so reverting a revert brings the original change back.
 * `commits` is in git log order (newest first); the result keeps that order.
 */
export declare function cancelReverts(commits: Commit[]): Commit[];
/** How a changelog groups its entries. */
export type Dialect = 'keepachangelog' | 'conventional' | 'flat';
export declare const SECTION_ORDER: Record<Dialect, string[]>;
export interface Entry {
    section: string;
    text: string;
    breaking: boolean;
    hash: string;
}
export interface GroupOptions {
    dialect: Dialect;
    /** Also list docs, tests, refactors, CI and chores (hidden by default). */
    includeMaintenance?: boolean;
    /** List commits that do not follow the convention (default true: a project that does not use
     * Conventional Commits would otherwise get an empty changelog). */
    includeOther?: boolean;
    /** Web URL of the repository, for linking `#12` references. */
    web?: string | null;
}
/** Turn commits (newest first) into changelog entries, after removing noise and reverted pairs. */
export declare function changelogEntries(commits: Commit[], opts: GroupOptions): Entry[];
/** Text used to tell whether two entries say the same thing (case, links, refs, punctuation). */
export declare function normalizeEntry(text: string): string;
