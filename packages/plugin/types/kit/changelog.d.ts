/**
 * Read and update a CHANGELOG.md without rewriting what people wrote by hand. The file's own
 * dialect (Keep a Changelog, conventional-changelog, or flat bullets) and heading style are
 * detected and reused; new entries are merged into the unreleased section, skipping ones that
 * say the same thing as an existing entry.
 */
import { type Dialect, type Entry } from './conventional.js';
export interface Release {
    heading: string;
    /** Version in the heading, if any (`0.1.0` in `## 0.1.0 (unreleased)`). */
    version: string | null;
    unreleased: boolean;
    /** Lines between the heading and the first group or bullet (kept as written). */
    intro: string[];
    /** `### Title` → bullet items (each item may span several lines). Untitled bullets use ''. */
    groups: Map<string, string[]>;
    /** Lines after the content we understand (kept as written). */
    outro: string[];
}
export interface ChangelogDoc {
    preamble: string[];
    releases: Release[];
    /** Link reference definitions at the end: `[1.2.0]: https://...`. */
    links: string[];
    dialect: Dialect;
}
export declare function parseChangelog(text: string): ChangelogDoc;
export declare function renderChangelog(doc: ChangelogDoc): string;
/** A new changelog in Keep a Changelog form. */
export declare function newChangelog(): ChangelogDoc;
/** The unreleased section, created at the top if missing. */
export declare function unreleased(doc: ChangelogDoc): Release;
/** Add entries to the unreleased section. Returns the ones that were new. */
export declare function addEntries(doc: ChangelogDoc, entries: Entry[]): Entry[];
/** True when the unreleased section has no entries. */
export declare function isEmptyRelease(r: Release): boolean;
export interface ReleaseInfo {
    version: string;
    date: string;
    /** Tag of this release and of the previous one, for compare links. */
    tag: string;
    previousTag: string | null;
    web: string | null;
}
/** The heading of a release, in the style the file already uses for its releases. */
export declare function releaseHeading(doc: ChangelogDoc, info: ReleaseInfo, unreleasedText?: string): string;
/**
 * Turn the unreleased section into a release: it gets the version heading, and (in Keep a
 * Changelog files) a fresh empty `[Unreleased]` heading goes above it. Link definitions are
 * updated when the file has them or the heading uses `[x.y.z]` references.
 */
export declare function cutRelease(doc: ChangelogDoc, info: ReleaseInfo): Release;
/** The body of one release (its groups and bullets), for release notes. */
export declare function releaseNotes(r: Release, dialect: Dialect): string;
