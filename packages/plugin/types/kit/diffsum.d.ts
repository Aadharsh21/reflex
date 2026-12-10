/**
 * Shrink a diff to what a reader (or a small model writing a commit message) needs: every
 * file with its counts, the symbols that changed, and as many changed lines as fit a budget,
 * shared fairly between files. Lockfiles, generated files and binaries get one line each.
 * Also guesses the commit type and scope from paths and from the repository's own history.
 */
export interface DiffHunk {
    /** The `@@ -a,b +c,d @@` header. */
    header: string;
    /** Function or section name git put after the header, if any. */
    context: string;
    lines: string[];
}
export interface DiffFile {
    path: string;
    oldPath: string | null;
    status: 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';
    binary: boolean;
    added: number;
    removed: number;
    hunks: DiffHunk[];
}
/** Parse `git diff` output (any context size, with or without `-M`). */
export declare function parseDiff(text: string): DiffFile[];
export declare function isLockfile(p: string): boolean;
export declare function isGenerated(p: string): boolean;
export type PathKind = 'lock' | 'generated' | 'doc' | 'test' | 'ci' | 'build' | 'source';
export declare function pathKind(p: string): PathKind;
export interface SymbolChanges {
    added: string[];
    removed: string[];
    /** Declarations that appear on both sides (signature or body edits). */
    changed: string[];
    /** Function or section names git reported for the edited hunks. */
    touched: string[];
}
export declare function symbolChanges(file: DiffFile): SymbolChanges;
export interface SummaryOptions {
    /** Characters to spend on changed lines (the file list and symbols are always included). */
    budget?: number;
    /** Longest changed line shown before it is cut. */
    maxLine?: number;
}
/**
 * Split `budget` between demands with water-filling: everyone gets an equal share of what is
 * left, capped at what they asked for, until the budget or the demands run out. Weights scale
 * the shares; demand sizes are dampened by the caller.
 */
export declare function fairShares(demands: number[], weights: number[], budget: number): number[];
/** A compact text summary of a diff that fits in roughly `budget` + a few hundred characters. */
export declare function summarizeDiff(files: DiffFile[], opts?: SummaryOptions): string;
export interface HistoryCommit {
    subject: string;
    files: string[];
}
export interface CommitStyle {
    /** Share of recent commits that follow Conventional Commits. */
    conventional: number;
    /** Share of conventional commits that name a scope. */
    scoped: number;
    /** Share of subjects (after the type prefix) that start with a lowercase letter. */
    lowercase: number;
    /** Share of subjects that end with a period. */
    period: number;
    /** Median subject length. */
    medianLength: number;
    /** Types the project uses, most common first. */
    types: string[];
    /** A few recent subjects, as examples of the house style. */
    examples: string[];
}
export declare function commitStyle(history: HistoryCommit[]): CommitStyle;
/** A commit type that follows from the paths alone, or null when it takes reading the change. */
export declare function typeFromPaths(paths: string[], whitespaceOnly?: boolean): string | null;
/**
 * The scope this repository would use for these paths. Learned from history first: each past
 * scoped commit votes for its scope on every folder it touched, and the current paths take the
 * votes of their deepest folder with any. Falls back to the package folder (`packages/x/`).
 */
export declare function scopeFromPaths(paths: string[], history: HistoryCommit[]): string | null;
