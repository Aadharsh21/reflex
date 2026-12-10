import type { EffectClass } from './effects.js';
import type { ShResult } from './shell.js';
/** Base class for every error the runtime raises on purpose. */
export declare class ReflexError extends Error {
    constructor(message: string);
}
/** The script called `abort()`: the run stops cleanly with status `aborted`. */
export declare class AbortError extends ReflexError {
}
/** An `assert()` in the script failed. */
export declare class AssertionFailedError extends ReflexError {
}
/** The script tried an effect it did not declare in `effects`. */
export declare class UndeclaredEffectError extends ReflexError {
    readonly effect: EffectClass;
    readonly detail: string;
    constructor(effect: EffectClass, detail: string);
}
/** An external effect needs a yes, and nobody gave one. The run is held, not failed. */
export declare class ConfirmationRequiredError extends ReflexError {
    readonly preview: string;
    readonly denied: boolean;
    constructor(preview: string, denied: boolean);
}
/** A shell command exited non-zero (use `.nothrow()` to inspect the result instead). */
export declare class ShellError extends ReflexError {
    readonly result: ShResult;
    constructor(result: ShResult);
}
/** `fs.edit` could not find the text it was asked to replace (the file drifted). */
export declare class EditMismatchError extends ReflexError {
    readonly path: string;
    readonly search: string;
    constructor(path: string, search: string);
}
/** An AI hole was called but no answer source is available. */
export declare class HoleUnavailableError extends ReflexError {
}
/** An AI hole answered outside what it was allowed to answer (or over its budget). */
export declare class HoleAnswerError extends ReflexError {
}
/** Verification needed a recorded result that the cassette does not have. */
export declare class MissingRecordingError extends ReflexError {
}
/**
 * In verify mode a command named a folder the run must not touch (the developer's real repo,
 * when a recorded command starts with `cd <repo>`): the run stops before it runs.
 */
export declare class OutsideSandboxError extends ReflexError {
}
