// The shape of one eval task. A task is a chore a developer repeats with different values: the
// harness has Claude Code do it twice (the recordings), lets Reflex compile those runs into a
// script, then asks for it a third time with new values (the held-out run) through `rfx`.

export type Params = Record<string, string>;

/** One step the offline stand-in for Claude takes. Live runs never use these. */
export type Action =
  | { bash: string }
  /** A PowerShell tool call (Claude Code on Windows); needs `pwsh` or Windows PowerShell. */
  | { pwsh: string }
  | { read: string }
  /** A Grep tool call; `input` is Claude Code's (pattern, path, glob, output_mode, -i, -n). */
  | { grep: Record<string, unknown> }
  /** A Glob tool call; `input` is Claude Code's (pattern, path). */
  | { glob: Record<string, unknown> }
  | { write: string; content: string }
  | { edit: string; old: string; new: string; all?: boolean };

export interface Commit {
  message: string;
  files: Record<string, string>;
  /** ISO date for both author and committer, so date-based tasks are reproducible. */
  date?: string;
  author?: string;
  tag?: string;
}

export interface Task {
  name: string;
  /** One line for the report. */
  summary: string;
  /** `judgment` tasks need real thinking each time; Reflex is not expected to help much. */
  kind: 'mechanical' | 'judgment';
  /** Files of the first commit. */
  files: Record<string, string>;
  /** Commits after the first one (tags, dates and authors included). */
  history?: Commit[];
  /** What the user types. */
  prompt: (p: Params) => string;
  /** Two recordings, then the held-out variant. */
  variants: [Params, Params, Params];
  /** Changes made to the repository before a variant runs (committed), such as a new bug. */
  before?: (dir: string, p: Params) => void;
  /** null when the task was done right, otherwise what is wrong. */
  check: (dir: string, p: Params) => string | null;
  /** What a careful Claude would do, for the offline stand-in only. */
  demo: (dir: string, p: Params) => Action[];
}
