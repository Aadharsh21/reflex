/** Parsers for git output and remotes. Pure: scripts run the commands, these read the text. */
export interface Remote {
    host: string;
    /** Owner path (may contain slashes for GitLab subgroups). */
    owner: string;
    repo: string;
    /** Browser URL of the repository, e.g. https://github.com/o/r. */
    web: string;
}
/**
 * Parse a remote URL: https://host/o/r(.git), git@host:o/r(.git), ssh://git@host[:port]/o/r,
 * git://host/o/r. Credentials in the URL are dropped.
 */
export declare function parseRemote(url: string): Remote | null;
export declare function isGitHub(r: Remote | null): boolean;
export interface StatusEntry {
    /** Index (staged) status letter, `?` for untracked. */
    index: string;
    /** Work tree status letter. */
    worktree: string;
    path: string;
    /** For renames and copies: the old path. */
    from?: string;
}
/** Parse `git status --porcelain=v1 -z` (paths with spaces and quotes come through raw). */
export declare function parseStatusZ(text: string): StatusEntry[];
export interface LogCommit {
    hash: string;
    subject: string;
    body: string;
    author: string;
    email: string;
    /** Author date, ISO 8601. */
    date: string;
    /** Ref names decorating the commit (`tag: v1.2.0`, `origin/main`). */
    refs: string[];
    files: string[];
}
/** Format for `git log` that `parseLog` reads: fields split by \x1f, commits by \x1e. */
export declare const LOG_FORMAT = "%x1e%H%x1f%s%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%b%x1f";
/** Parse `git log --format=LOG_FORMAT [--name-only]`. */
export declare function parseLog(text: string): LogCommit[];
/** Tag naming the repository already uses: `v1.2.3`, `1.2.3`, `name@1.2.3`, `name-v1.2.3`. */
export interface TagStyle {
    prefix: string;
}
export declare function tagStyle(tags: string[]): TagStyle;
/** The version in a tag of that style, or null. */
export declare function versionFromTag(tag: string, style: TagStyle): string | null;
/**
 * Contents from `git cat-file --batch` output, one entry per requested object, in order
 * (null when missing). Sizes are bytes, so this walks the UTF-8 bytes, not the characters.
 */
export declare function parseCatFileBatch(stdout: string): (string | null)[];
