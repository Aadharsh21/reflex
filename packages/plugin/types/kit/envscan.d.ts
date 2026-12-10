/**
 * Environment variables: the names a `.env`-style file defines (values are never kept) and
 * the names code reads, across common languages and config formats.
 */
/** Names defined in a dotenv file. Values are skipped as they are read and never returned. */
export declare function envFileKeys(text: string): string[];
/** True for files worth scanning for variable names. */
export declare function scanTarget(path: string): boolean;
/** Variables read by one file's text. */
export declare function envUsages(path: string, text: string): Set<string>;
/** Variables every platform provides; never reported as missing from the example file. */
export declare const PROVIDED: Set<string>;
/** Example files, most common name first. */
export declare const EXAMPLE_FILES: string[];
export declare const ENV_FILES: string[];
