/**
 * Find and change a project's version in its manifest files, editing only the characters of
 * the version itself so formatting, key order and comments stay exactly as they were.
 */
export interface Span {
    start: number;
    end: number;
}
export interface VersionHit {
    version: string;
    spans: Span[];
}
/** Replace every span with `next` (spans must not overlap). */
export declare function replaceSpans(text: string, spans: Span[], next: string): string;
type JsonPath = (string | number)[];
/**
 * Spans of the string values at the given paths, found by a small parser that keeps offsets
 * (JSON.parse loses them). Returns null for text that is not valid JSON.
 */
export declare function jsonStringSpans(text: string, paths: JsonPath[]): Map<string, Span & {
    value: string;
}> | null;
/** `name` in a TOML table (to find the project's own entry in a lockfile). */
export declare function tomlString(text: string, table: string, key: string): string | null;
export type VersionKind = 'package.json' | 'package-lock.json' | 'pyproject.toml' | 'Cargo.toml' | 'Cargo.lock' | 'uv.lock' | 'csproj' | 'pom.xml' | 'gradle' | 'gradle.properties' | 'setup.cfg' | 'setup.py' | 'python-module' | 'VERSION' | 'deno.json';
/** What kind of version file a path is, by name. */
export declare function versionKind(path: string): VersionKind | null;
/**
 * The version in a file, with the spans to edit. `packageName` picks the project's own entry
 * in lockfiles that list many packages.
 */
export declare function findVersion(path: string, text: string, packageName?: string): VersionHit | null;
/** True when `pyproject.toml` declares the version as dynamic (set by the build tool). */
export declare function isDynamicPythonVersion(pyproject: string): boolean;
/** Where a dynamic Python version lives: hatch `path`, or setuptools `attr = "pkg.__version__"`. */
export declare function pythonVersionSource(pyproject: string): string | null;
/** Manifest files, most authoritative first; lockfiles follow their manifest. */
export declare const VERSION_MANIFESTS: string[];
export declare const VERSION_LOCKFILES: string[];
export {};
