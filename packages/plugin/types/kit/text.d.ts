/** Small text helpers shared by the kit modules. All pure. */
/** Remove terminal color and cursor codes. */
export declare function stripAnsi(text: string): string;
/**
 * Turn raw terminal output into the lines a person saw: CRLF becomes LF, and a line rewritten
 * with carriage returns (progress bars, spinners) keeps only its last version.
 */
export declare function cleanLines(text: string): string[];
/** Shorten to `max` characters, marking the cut. */
export declare function clip(text: string, max: number): string;
/** "1 file", "3 files". */
export declare function plural(n: number, word: string, many?: string): string;
/** 1536 → "1.5 KB". */
export declare function formatBytes(n: number): string;
/** 12345.678 → "12,345.68" (two decimals at most, none for integers). */
export declare function formatNumber(n: number): string;
/** A plain-text table with aligned columns (no borders), for terminal output. */
export declare function textTable(rows: string[][], align?: ('left' | 'right')[]): string;
/** A Markdown table. Pipes inside cells are escaped. */
export declare function markdownTable(header: string[], rows: string[][]): string;
/** Forward slashes, no leading "./". */
export declare function posixPath(p: string): string;
/**
 * A path as the user would write it relative to `root`: absolute paths inside the root lose
 * the prefix (any slash style, any drive-letter case); everything else is returned as is.
 */
export declare function relativeTo(path: string, root: string): string;
/** A deterministic pseudo-random generator (xorshift32), so sampled output is repeatable. */
export declare function seededRandom(seed?: number): () => number;
/** Folder (inside the repository) where scripts leave reports for you or Claude to read. */
export declare const OUT_DIR = ".reflex/out";
/**
 * The files a script writes to leave a report: the report itself and a `.gitignore` that keeps
 * the folder out of commits. Write them with the script's `fs` so the writes are tracked.
 */
export declare function reportFiles(name: string, markdown: string): {
    path: string;
    content: string;
}[];
