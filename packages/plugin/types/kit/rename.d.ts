/**
 * Rename a name everywhere it appears, in every case style at once: renaming `user profile`
 * to `account` turns `userProfile` into `account`, `UserProfileCard` into `AccountCard`,
 * `USER_PROFILE_ID` into `ACCOUNT_ID` and `user-profile.css` into `account.css`. Matching is by
 * whole subwords, so `username` (one word) is left alone, and plurals follow (`users` becomes
 * `accounts`).
 */
/** Words of an identifier or phrase: camelCase, PascalCase, snake_case, kebab-case, spaces. */
export declare function splitWords(text: string): string[];
/** English plural, good enough for identifiers. */
export declare function pluralize(word: string): string;
export interface RenameRule {
    from: string[];
    to: string[];
    /** Also rename plurals (`users` → `accounts`). Default true. */
    plurals?: boolean;
    /** `to` as the user typed it, used for a token that is exactly the old name. */
    toTyped?: string;
    /**
     * How a lone lowercase name grows into several words in this file: `snake` for languages
     * that use snake_case (Python, Ruby, Rust), `kebab` for stylesheets, else as typed.
     */
    loneStyle?: 'snake' | 'kebab';
}
/** The lone-name style a file's language uses, from its extension. */
export declare function loneStyleFor(path: string): RenameRule['loneStyle'];
export declare function renameRule(from: string, to: string, plurals?: boolean): RenameRule;
/** The new spelling of one token, or null if the old name is not in it. */
export declare function renameToken(token: string, rule: RenameRule): string | null;
export interface TextRename {
    text: string;
    count: number;
    /** old token → new token, with how often. */
    changes: Map<string, {
        to: string;
        count: number;
    }>;
}
/** Rename in a whole text. Tokens are runs of letters and digits joined by `_` or `-`. */
export declare function renameInText(text: string, rule: RenameRule): TextRename;
/** Rename the name inside a path's segments (folders and file name, extension kept). */
export declare function renamePath(path: string, rule: RenameRule): string;
/** How often the new name already appears: renaming into an existing name merges two things. */
export declare function existingUses(text: string, rule: RenameRule): number;
