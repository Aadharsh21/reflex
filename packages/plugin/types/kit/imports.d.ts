/**
 * Import graphs: which files a file imports (JavaScript/TypeScript, Python, Go), resolved to
 * files in the repository, and the reverse closure "everything that depends on these changed
 * files", used to pick the tests a change can affect.
 */
/** Raw import specifiers in a file (strings as written). */
export declare function importSpecifiers(path: string, text: string): string[];
export interface ResolveContext {
    /** Every file in the repository (POSIX paths relative to the root). */
    files: Set<string>;
    /** tsconfig `paths`: "@/*" → ["src/*"]. */
    aliases?: Record<string, string[]>;
    /** Workspace package name → its folder: "@reflex/core" → "packages/core". */
    packages?: Record<string, string>;
    /** Go module path from go.mod. */
    goModule?: string | null;
}
/** The repository file(s) an import refers to; empty for packages outside the repo. */
export declare function resolveImport(from: string, spec: string, ctx: ResolveContext): string[];
/** file → files it imports. */
export type ImportGraph = Map<string, Set<string>>;
export declare function buildImportGraph(sources: {
    path: string;
    text: string;
}[], ctx: ResolveContext): ImportGraph;
/** Every file that depends on any of `changed`, directly or through others, plus `changed`. */
export declare function dependents(graph: ImportGraph, changed: string[]): Set<string>;
/** tsconfig.json `compilerOptions.paths`, read leniently (comments and trailing commas allowed). */
export declare function tsconfigAliases(text: string): Record<string, string[]>;
/**
 * Workspace package name → folder, from the repository's package.json files (the root's own
 * name included only when it is imported by name, which is rare, so it is skipped).
 */
export declare function workspacePackages(manifests: {
    path: string;
    text: string;
}[]): Record<string, string>;
/** The module path declared in go.mod. */
export declare function goModulePath(text: string): string | null;
