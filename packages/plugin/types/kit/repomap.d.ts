/**
 * A ranked map of a repository's code: each file's definitions (functions, classes, methods,
 * types) with their signatures, the files ordered by PageRank over a "file A uses a name that
 * file B defines" graph, cut to a size budget. The same idea Aider uses for its repo map, here
 * with per-language patterns instead of a parser, so it needs nothing installed.
 */
/**
 * Tests, examples, demos, fixtures and benchmarks: their use of a name says less about its
 * importance than use by the product's own code, and they are rarely what someone looks for.
 */
export declare function isAuxiliary(path: string): boolean;
export type SymbolKind = 'function' | 'class' | 'method' | 'type' | 'const' | 'module';
export interface SymbolDef {
    name: string;
    kind: SymbolKind;
    line: number;
    signature: string;
    exported: boolean;
    /** Nested inside a class or type (a method). */
    member: boolean;
}
export interface FileSymbols {
    path: string;
    defs: SymbolDef[];
    /** Identifier → how often it appears in the file. */
    idents: Map<string, number>;
}
/** Definitions and identifier counts of one file. Files of unknown languages give no defs. */
export declare function extractSymbols(path: string, text: string): FileSymbols;
export interface RankedFile {
    path: string;
    rank: number;
    /** Definitions worth showing, with how many other non-test files use each name. */
    defs: {
        def: SymbolDef;
        usedBy: number;
    }[];
}
export interface PageRankOptions {
    damping?: number;
    iterations?: number;
    /** Files to favor (the random surfer restarts there more often): recently changed files. */
    focus?: string[];
}
/**
 * PageRank over a weighted directed graph given as adjacency maps. Ranks sum to 1; nodes with
 * no outgoing weight spread their rank over the restart distribution.
 */
export declare function pageRank(nodes: string[], edges: Map<string, Map<string, number>>, opts?: PageRankOptions): Map<string, number>;
export declare function rankFiles(files: FileSymbols[], opts?: PageRankOptions): RankedFile[];
export interface MapOptions {
    /** Characters to fill (about 4 characters per token). */
    budget?: number;
    /** Most definitions listed per file. */
    perFile?: number;
    /** Also list test files (they always count as users of other files' names). */
    tests?: boolean;
}
/** The text of the map: files in rank order with their most-used definitions, within budget. */
export declare function renderRepoMap(ranked: RankedFile[], opts?: MapOptions): {
    text: string;
    files: number;
    omitted: number;
};
