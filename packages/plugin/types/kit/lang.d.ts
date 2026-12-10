/** Languages by file extension, for layout summaries and symbol extraction. */
export declare function languageOf(path: string): string | null;
export declare function isCode(path: string): boolean;
/**
 * The area a path belongs to, for grouping changes: the package folder in a monorepo
 * (`packages/router`), else the first folder (`src`), else the root.
 */
export declare function areaOf(path: string): string;
