import type { EffectClass } from '@reflex/core/effects';
import type { CodePlace } from '@reflex/core/inline-code';
import type { Action } from '@reflex/core/ir';

/** What kept a recorded task from becoming a script. */
export type RefusalCause =
  | 'mcp'
  | 'web'
  | 'tool'
  | 'judgment'
  | 'nothing-to-replay'
  | 'different-steps'
  | 'one-run';

export interface Refusal {
  ok: false;
  reason: string;
  cause: RefusalCause;
  /** The recorded step that blocked it, in words a user recognizes, when it was one step. */
  step?: string;
}

/** A recorded step as the user would recognize it: the command, the file, or the tool. */
export function describeStep(a: Action): string {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const what =
    a.kind === 'shell'
      ? text(a.args.command)
      : a.kind === 'web'
        ? `${a.tool} ${text(a.args.url) || text(a.args.query)}`
        : a.kind === 'read' || a.kind === 'write' || a.kind === 'edit'
          ? `${a.kind} ${text(a.args.path)}`
          : a.tool;
  const line = what.replace(/\s+/g, ' ').trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/**
 * A piece of generated text: a literal, or a reference to a binding. A `raw` reference sits in
 * a quoted heredoc body, where Bash reads text as-is, so its value goes in without shell quotes.
 */
/**
 * A template piece. `raw` refs go in as plain text (a quoted heredoc body); with `quote: "'"`
 * they sit inside a PowerShell single-quoted string and their quotes are doubled. `code` refs
 * sit in the code of `node -e` or `python3 -c`; the place says how the value is written there, so
 * that it stays a value.
 */
export type Part = { lit: string } | { ref: string; raw?: true; quote?: "'"; code?: CodePlace };
export type Template = Part[];

/** How a derived value is pulled out of an earlier step's output. */
export type Extraction =
  | { type: 'json'; path: (string | number)[] }
  | { type: 'regex'; source: string }
  | { type: 'trim' }
  /** One past the highest number the pattern finds, zero-padded (the next migration number). */
  | { type: 'next'; source: string; width: number }
  /**
   * A list from an earlier output: group 1 of each line `source` matches (stopping at a line
   * equal to `until`), each written as `prefix` + item, one per line (`- <subject>` per commit).
   * With `format`, each item is `format` with `$1`, `$2`... replaced by the line's groups
   * (`- $1 $2 ($3)` from `%h|%s|%an` lines).
   */
  | { type: 'lines'; source: string; until?: string; prefix: string; format?: string }
  /** The lines of an earlier output, sorted (`nocase`: ignoring case first), optionally unique. */
  | { type: 'sorted'; unique: boolean; nocase: boolean };

/**
 * A part of a typed file path. For `docs/guides/setup.md`: `folder` is `docs/guides`, `no-ext`
 * is `docs/guides/setup`, `route` is `guides/setup` (the page's address on a site whose pages
 * are in `docs`) and `stem` is `setup`.
 */
export type PathPart = 'folder' | 'no-ext' | 'route' | 'stem';

export type Transform =
  | 'lower'
  | 'upper'
  | 'capitalize'
  | 'bump-patch'
  | 'bump-minor'
  | 'bump-major'
  | PathPart
  /** Escaped for a regular expression (`1.4.0` written as `1\.4\.0` in a `sed` pattern). */
  | 'regex-escape';

export interface ParamSpec {
  type: 'string' | 'number' | 'boolean' | 'enum';
  options?: string[];
  /** Required params must be given each run; optional ones default to the recorded value. */
  required: boolean;
  description: string;
}

/**
 * A literal from the recorded episode that varies between runs, and where its value comes from
 * (ARCHITECTURE.md section 7.1 step 6).
 */
export interface Binding {
  id: string;
  /** The value seen in the recording. */
  value: string;
  kind: 'param' | 'env' | 'derived' | 'judgment';
  /** Parameter or variable name in the generated code. */
  name: string;
  param?: ParamSpec;
  /** TypeScript expression for env values, e.g. `env.today()`. */
  env?: string;
  derived?: { from: number; how: Extraction } | { of: string; transform: Transform };
  judgment?: { purpose: string; inputs: number[]; instructions: string; maxOutputTokens: number };
  /** Also matches inside snake_case or kebab-case names (typed inside one: `<n>_add_email.sql`). */
  loose?: boolean;
}

export interface ShStep {
  kind: 'sh';
  seq: number;
  name: string;
  comment?: string;
  /** The recorded command. */
  command: string;
  /** Which shell Claude ran it in: the Bash tool, or the PowerShell tool on Windows. */
  shell: 'bash' | 'powershell';
  /** Bash source with references; literal parts are raw Bash. */
  template: Template;
  external: boolean;
  /**
   * A read-only list of commands Claude chained with `;` (`git log ...; echo ---; ls reports`):
   * like the shell, a probe that finds nothing (`ls` of a missing folder) does not stop the run.
   */
  tolerant?: boolean;
  /** Variable holding the result, when later steps read its output. */
  outputVar?: string;
  /** Print the output (read-only steps whose output was the point of the task). */
  logOutput?: boolean;
}

export interface ReadStep {
  kind: 'read';
  seq: number;
  path: string;
  /** The path with parameters in it, when the file read depends on them. */
  pathTemplate?: Template;
  outputVar: string;
}

/** A content search Claude ran with its Grep tool, replayed with `fs.grep`. */
export interface GrepStep {
  kind: 'grep';
  seq: number;
  pattern: string;
  opts: {
    path?: string;
    glob?: string;
    ignoreCase?: boolean;
    mode?: 'content' | 'files' | 'count';
  };
  outputVar: string;
}

/** A file search Claude ran with its Glob tool, replayed with `fs.glob` (one path per line). */
export interface GlobStep {
  kind: 'glob';
  seq: number;
  pattern: string;
  outputVar: string;
}

export interface WriteStep {
  kind: 'write';
  seq: number;
  name: string;
  path: Template;
  content: Template;
}

export interface EditStep {
  kind: 'edit';
  seq: number;
  name: string;
  path: Template;
  hunks: { old: Template; new: Template; replaceAll: boolean }[];
  /** The edit adds one text to a JSON file under a key the user typed; `hunks` is then empty. */
  entry?: { key: Template; value: Template };
}

/** A step that ran in only some recorded runs runs only when this holds (branch inference). */
export type Condition =
  | { kind: 'output-includes'; seq: number; token: string }
  | { kind: 'judge'; question: string; inputs: number[] };

export type StepPlan = (ShStep | ReadStep | GrepStep | GlobStep | WriteStep | EditStep) & {
  when?: Condition;
};

export interface ScriptPlan {
  name: string;
  description: string;
  intent: string;
  episodeId: string;
  recordedAt: number;
  bindings: Binding[];
  steps: StepPlan[];
  effects: EffectClass[];
}

export function lit(s: string): Template {
  return s === '' ? [] : [{ lit: s }];
}

export function refsOf(t: Template): string[] {
  return t.flatMap((p) => ('ref' in p ? [p.ref] : []));
}
