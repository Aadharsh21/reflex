import type { EffectClass } from '@reflex/core/effects';
import type { ShResult } from './shell.ts';

/** Base class for every error the runtime raises on purpose. */
export class ReflexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The script called `abort()`: the run stops cleanly with status `aborted`. */
export class AbortError extends ReflexError {}

/** An `assert()` in the script failed. */
export class AssertionFailedError extends ReflexError {}

/** The script tried an effect it did not declare in `effects`. */
export class UndeclaredEffectError extends ReflexError {
  readonly effect: EffectClass;
  readonly detail: string;
  constructor(effect: EffectClass, detail: string) {
    super(
      `Undeclared ${effect} effect: ${detail}. Add '${effect}' to the script's effects to allow it.`,
    );
    this.effect = effect;
    this.detail = detail;
  }
}

/** An external effect needs a yes, and nobody gave one. The run is held, not failed. */
export class ConfirmationRequiredError extends ReflexError {
  readonly preview: string;
  readonly denied: boolean;
  constructor(preview: string, denied: boolean) {
    super(denied ? `Declined: ${preview}` : `Needs confirmation: ${preview}`);
    this.preview = preview;
    this.denied = denied;
  }
}

/** A shell command exited non-zero (use `.nothrow()` to inspect the result instead). */
export class ShellError extends ReflexError {
  readonly result: ShResult;
  constructor(result: ShResult) {
    const tail = (result.stderr || result.stdout).trim().split('\n').slice(-5).join('\n');
    super(
      `Command failed with exit code ${result.exitCode}: ${result.command}${tail ? `\n${tail}` : ''}`,
    );
    this.result = result;
  }
}

/** `fs.edit` could not find the text it was asked to replace (the file drifted). */
export class EditMismatchError extends ReflexError {
  readonly path: string;
  readonly search: string;
  constructor(path: string, search: string) {
    super(`Edit target not found in ${path}: ${JSON.stringify(search.slice(0, 80))}`);
    this.path = path;
    this.search = search;
  }
}

/** An AI hole was called but no answer source is available. */
export class HoleUnavailableError extends ReflexError {}

/** An AI hole answered outside what it was allowed to answer (or over its budget). */
export class HoleAnswerError extends ReflexError {}

/** Verification needed a recorded result that the cassette does not have. */
export class MissingRecordingError extends ReflexError {}

/**
 * In verify mode a command named a folder the run must not touch (the developer's real repo,
 * when a recorded command starts with `cd <repo>`): the run stops before it runs.
 */
export class OutsideSandboxError extends ReflexError {}
