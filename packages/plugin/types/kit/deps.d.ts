/**
 * Dependencies declared in manifests (package.json, requirements files, pyproject, Cargo.toml,
 * go.mod), and what changed between two versions of one.
 */
export type Deps = Map<string, string>;
/** Dependencies declared in a manifest, by file name; null for files that are not manifests. */
export declare function readDeps(path: string, text: string): Deps | null;
export declare function isManifest(path: string): boolean;
export interface DepChange {
    name: string;
    from: string | null;
    to: string | null;
}
/** What was added, removed or changed between two versions of a manifest. */
export declare function diffDeps(before: Deps, after: Deps): {
    added: DepChange[];
    removed: DepChange[];
    changed: DepChange[];
};
