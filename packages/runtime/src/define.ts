import type { EffectClass } from '@reflex/core/effects';
import type { z } from 'zod';
import type { ShResult } from './shell.ts';

/** Runtime API version. Bump the major when a change can break existing scripts. */
export const RUNTIME_API_VERSION = '1.2.0';

/** How a run treats side effects. */
export type RunMode =
  /** Everything runs for real; external effects ask first. */
  | 'live'
  /** Reads run; every write and external effect is printed instead of performed. */
  | 'dry-run'
  /** Inside a sandbox copy: reads and local writes run, external effects replay recordings. */
  | 'verify'
  /** Like live, and every result is saved to a cassette for later verification. */
  | 'record';

/** A shell command that runs when awaited. */
export interface ShellCommand extends PromiseLike<ShResult> {
  /** Resolve with the result even when the exit code is non-zero. */
  nothrow(): ShellCommand;
  /** Do not echo this command in run output (it is still journaled). */
  quiet(): ShellCommand;
}

export interface ShellOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  input?: string;
}

/**
 * Tagged-template shell. Interpolated values are quoted as single words (arrays become several
 * words, a previous `ShResult` becomes its trimmed stdout). Commands run under Bash (Git Bash on
 * Windows), the same shell Claude Code used when they were recorded.
 *
 * @example const r = await sh`git log ${tag}..HEAD --oneline`;
 */
export interface Sh {
  (strings: TemplateStringsArray, ...values: unknown[]): ShellCommand;
  /** Run a complete command string as-is (no quoting is applied). */
  raw(command: string): ShellCommand;
  /** Override the effect class Reflex infers from the command. */
  as(effect: EffectClass): Sh;
  /** Same shell with a different working directory, environment, timeout or stdin. */
  with(opts: ShellOptions): Sh;
}

/** One replacement for `fs.edit`. */
export interface EditSpec {
  /** Exact text to find. */
  old: string;
  /** Replacement text. */
  new: string;
  /** Replace every occurrence instead of exactly one. */
  replaceAll?: boolean;
}

/** What `fs.stat` reports about a path. */
export interface FileInfo {
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
}

/** One entry of `fs.list`. */
export interface DirEntry {
  name: string;
  isDirectory: boolean;
}

/**
 * Workspace file access. Paths are relative to the run's working directory. Writes outside it
 * count as `unknown` effects, so they ask first like anything external.
 */
export interface ReflexFs {
  read(path: string): Promise<string>;
  readJson<T = unknown>(path: string): Promise<T>;
  exists(path: string): Promise<boolean>;
  /** Files matching a glob such as `src/**\/*.ts` (skips `.git` and `node_modules`). */
  glob(pattern: string): Promise<string[]>;
  write(path: string, content: string): Promise<void>;
  writeJson(path: string, value: unknown): Promise<void>;
  append(path: string, content: string): Promise<void>;
  prepend(path: string, content: string): Promise<void>;
  /** Apply exact-text replacements; throws `EditMismatchError` if a target is missing. */
  edit(path: string, ...edits: EditSpec[]): Promise<void>;
  /**
   * Add one text to a JSON file under a dotted key (`cart.promo`), keeping the rest of the file as
   * written. Throws if the key is already there. (Since 1.2.2.)
   */
  addJsonEntry(path: string, key: string, value: string): Promise<void>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  /** Size, modification time and kind, or `null` if nothing is there. (Since 1.1.0.) */
  stat(path: string): Promise<FileInfo | null>;
  /** Entries of a directory, sorted by name. (Since 1.1.0.) */
  list(path: string): Promise<DirEntry[]>;
  /**
   * Move or rename a file or folder, creating the target's parent folders. Refuses to replace
   * an existing target unless `overwrite` is set. Works across drives. (Since 1.1.0.)
   */
  move(from: string, to: string, opts?: { overwrite?: boolean }): Promise<void>;
  /**
   * Search file contents with a regular expression, like Claude Code's Grep tool (skips `.git`
   * and `node_modules`). Returns `path:line:text` lines (`content`, the default), matching
   * paths (`files`), or `path:count` lines (`count`); paths use `/`. (Since 1.2.0.)
   */
  grep(pattern: string, opts?: GrepOptions): Promise<string>;
}

/** Where and how `fs.grep` searches. */
export interface GrepOptions {
  /** A file or folder to search in (default: the working directory). */
  path?: string;
  /** Only files whose path matches this glob (`*.md`, `src/**\/*.ts`). */
  glob?: string;
  ignoreCase?: boolean;
  mode?: 'content' | 'files' | 'count';
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  json<T = unknown>(): T;
}

export interface HttpRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Record<string, unknown>;
}

/** HTTP client. GET and HEAD are reads; every other method is an external effect. */
export interface ReflexHttp {
  request(url: string, init?: HttpRequest): Promise<HttpResponse>;
  get(url: string, headers?: Record<string, string>): Promise<HttpResponse>;
  post(
    url: string,
    body?: HttpRequest['body'],
    headers?: Record<string, string>,
  ): Promise<HttpResponse>;
}

export interface HoleOptions {
  input?: unknown;
  instructions?: string;
  maxOutputTokens?: number;
  model?: string;
}

/** Typed AI holes: small budgeted judgment calls. Full implementation arrives in M7. */
export interface Holes {
  write(name: string, opts: HoleOptions): Promise<string>;
  choose<T extends string>(name: string, options: readonly T[], opts?: HoleOptions): Promise<T>;
  judge(name: string, opts: HoleOptions): Promise<{ answer: boolean; reason: string }>;
  extract<T>(name: string, schema: z.ZodType<T>, opts: HoleOptions): Promise<T>;
  fix(name: string, opts: HoleOptions): Promise<string>;
}

/** Named, journaled unit of work. Completed steps are skipped when a run is resumed. */
export interface StepFn {
  <T>(name: string, fn: () => T | PromiseLike<T>): Promise<T>;
  /** A step with external effects: asks once (per policy) before it starts. */
  external<T>(name: string, fn: () => T | PromiseLike<T>): Promise<T>;
}

export interface GitHelpers {
  root(): Promise<string>;
  head(): Promise<string>;
  branch(): Promise<string>;
  isClean(): Promise<boolean>;
  lastTag(): Promise<string | null>;
}

export interface EnvHelpers {
  get(name: string): string | undefined;
  /** The run's working directory (the repository root inside a repository). */
  readonly cwd: string;
  /**
   * The folder the user ran the script from: `cwd` or a folder below it. Resolve paths the user
   * typed against this. (Since 1.1.0.)
   */
  readonly invokedFrom: string;
  readonly os: NodeJS.Platform;
  /** Current time; pinned to the recorded time during verification. */
  now(): Date;
  /** Today's date as YYYY-MM-DD in the local time zone. */
  today(): string;
}

export interface RunContext<P> {
  params: P;
  mode: RunMode;
  sh: Sh;
  /**
   * Tagged-template PowerShell, for commands recorded through Claude Code's PowerShell tool on
   * Windows. Values are single-quoted; runs `pwsh` when installed, else Windows PowerShell.
   */
  ps: Sh;
  fs: ReflexFs;
  http: ReflexHttp;
  hole: Holes;
  step: StepFn;
  git: GitHelpers;
  env: EnvHelpers;
  log(message: string): void;
  /** Stop the run cleanly (status `aborted`). */
  abort(message: string): never;
  /**
   * Fail the run with `message` unless `condition` holds. Typed as `void` rather than an
   * assertion signature so it can be destructured from the context (TS2775 otherwise).
   */
  assert(condition: unknown, message: string): void;
  /**
   * Run another script from the library and return what it returns (chains, F8.1). Its own
   * effects policy applies; a held or failed run stops this one. Available in `rfx` runs.
   */
  call(name: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface ReflexDefinition<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  params?: S;
  /** Effects the script may perform. Defaults to read and local-write. */
  effects?: EffectClass[];
  /** Other names the router may match. */
  aliases?: string[];
  /**
   * What `run` returns, checked after every run. Declaring it lets chains wire this script's
   * output into the next script's parameters and catch type mismatches when the chain is made.
   */
  output?: z.ZodType;
  /** For chains: the scripts it runs, in order (shown by `rfx list`, used by the router). */
  chain?: string[];
  /**
   * Prompts that should run this script, for the router (recorded runs add their own). A string
   * is a prompt with no parameters; an object also says which parameters it implies. (Since 1.1.0.)
   */
  examples?: (string | { prompt: string; params?: Record<string, unknown> })[];
  /**
   * What must be present for the script to make sense, checked before it is offered or run:
   * `git` (inside a repository), `file:<path>` (relative to the repository root, or the working
   * folder outside one), `bin:<name>` (a program on PATH), or several joined with `|` meaning
   * any one of them. (Since 1.1.0.)
   */
  requires?: string[];
  run(ctx: RunContext<z.output<S>>): unknown | Promise<unknown>;
}

export const DEFINITION = Symbol.for('reflex.definition');

export type DefinedReflex<S extends z.ZodType = z.ZodType> = ReflexDefinition<S> & {
  readonly [DEFINITION]: typeof RUNTIME_API_VERSION;
};

/**
 * Declare a Reflex script. The default export of every script file.
 *
 * @example
 * export default defineReflex({
 *   name: 'weekly-report',
 *   description: 'Summarize the last week of commits',
 *   params: z.object({ since: z.string().default('1 week ago') }),
 *   effects: ['read', 'local-write'],
 *   async run({ params, sh, fs }) { ... },
 * });
 */
export function defineReflex<S extends z.ZodType>(def: ReflexDefinition<S>): DefinedReflex<S> {
  if (!def || typeof def.run !== 'function')
    throw new TypeError('defineReflex needs a run function');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(def.name ?? '')) {
    throw new TypeError(`Script name "${def.name}" must be lowercase letters, digits and dashes`);
  }
  return Object.freeze({ ...def, [DEFINITION]: RUNTIME_API_VERSION }) as DefinedReflex<S>;
}

/** True for values produced by `defineReflex` (works across separately bundled copies). */
export function isDefinedReflex(v: unknown): v is DefinedReflex {
  return typeof v === 'object' && v !== null && DEFINITION in v;
}
