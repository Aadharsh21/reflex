/**
 * Pull the failures out of tool output: compiler and type errors, lint findings and failing
 * tests, from the formats common tools print (tsc, ESLint, Biome, Ruff, mypy, pyright, pytest,
 * Vitest, Jest, go test, cargo, Maven, Gradle, dotnet, GitHub Actions annotations), with a
 * generic fallback. The result is short enough to read at a glance and to hand to a model.
 */
export interface Failure {
    kind: 'error' | 'warning' | 'test';
    /** Which parser found it (`tsc`, `pytest`, ...). */
    source: string;
    file?: string;
    line?: number;
    col?: number;
    /** Rule or error code (`TS2322`, `no-unused-vars`, `F401`, `E0425`). */
    code?: string;
    /** For tests: the test's name. */
    test?: string;
    message: string;
    /** A few lines that explain it (expected/received, the assertion, the location). */
    detail: string[];
}
export interface ExtractOptions {
    /** Repository root, so absolute paths come out relative. */
    root?: string;
}
/** Every failure in some tool output, deduplicated, in the order they were printed. */
export declare function extractFailures(output: string, opts?: ExtractOptions): Failure[];
/** The last `n` meaningful lines of output (where most tools print their summary). */
export declare function tail(output: string, n?: number): string[];
export interface SummaryLimits {
    /** Most failures shown per file. */
    perFile?: number;
    /** Most failures shown in all. */
    total?: number;
    /** Include warnings (errors and failing tests are always shown). */
    warnings?: boolean;
}
/** A short, grouped report: failing tests first, then errors by file, then warnings. */
export declare function formatFailures(failures: Failure[], limits?: SummaryLimits): string;
/** "3 errors, 2 failing tests, 1 warning". */
export declare function countLine(failures: Failure[]): string;
