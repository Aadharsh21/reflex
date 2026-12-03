/**
 * Shrink a diff to what a reader (or a small model writing a commit message) needs: every
 * file with its counts, the symbols that changed, and as many changed lines as fit a budget,
 * shared fairly between files. Lockfiles, generated files and binaries get one line each.
 * Also guesses the commit type and scope from paths and from the repository's own history.
 */

import { posixPath } from './text.ts';

export interface DiffHunk {
  /** The `@@ -a,b +c,d @@` header. */
  header: string;
  /** Function or section name git put after the header, if any. */
  context: string;
  lines: string[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';
  binary: boolean;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

const unquote = (p: string) => (p.startsWith('"') ? (JSON.parse(p) as string) : p);

/** Parse `git diff` output (any context size, with or without `-M`). */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git ("?a\/.+?"?) ("?b\/.+"?)$/.exec(line);
      const b = m ? unquote(m[2]!).replace(/^b\//, '') : line.slice(11);
      cur = {
        path: b,
        oldPath: null,
        status: 'modified',
        binary: false,
        added: 0,
        removed: 0,
        hunks: [],
      };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (hunk === null) {
      if (line.startsWith('new file mode')) cur.status = 'added';
      else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        cur.status = 'renamed';
        cur.oldPath = unquote(line.slice(12));
      } else if (line.startsWith('copy from ')) {
        cur.status = 'copied';
        cur.oldPath = unquote(line.slice(10));
      } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') cur.binary = true;
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null')
        cur.path = unquote(line.slice(4)).replace(/^b\//, '');
    }
    const h = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (h) {
      hunk = { header: line, context: h[1]!.trim(), lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('+')) {
      cur.added++;
      hunk.lines.push(line);
    } else if (line.startsWith('-')) {
      cur.removed++;
      hunk.lines.push(line);
    } else if (line.startsWith(' ') || line === '') hunk.lines.push(line);
  }
  for (const f of files) f.path = posixPath(f.path);
  return files;
}

const LOCKFILE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|pdm\.lock|go\.sum|composer\.lock|Gemfile\.lock|mix\.lock|pubspec\.lock|packages\.lock\.json|flake\.lock)$/;
const GENERATED =
  /(?:^|\/)(?:dist|build|out|vendor|node_modules|\.next|coverage|__snapshots__|target|bin\/Release|obj)\/|\.(?:min\.(?:js|css)|map|snap|pb\.go|g\.dart|generated\.\w+)$|_pb2\.py$/;
const DOC =
  /(?:^|\/)(?:docs?|documentation)\/|\.(?:md|mdx|rst|adoc|txt)$|(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE)(?:\.\w+)?$/i;
const TEST =
  /(?:^|\/)(?:tests?|__tests__|spec|specs|testdata|fixtures|e2e)\/|(?:\.|_)(?:test|spec)\.\w+$|(?:^|\/)test_[^/]+\.py$|_test\.go$|Tests?\.(?:cs|java|kt)$/;
const CI =
  /(?:^|\/)(?:\.github\/workflows|\.circleci|\.gitlab-ci\.yml|\.buildkite|azure-pipelines\.yml|Jenkinsfile|\.travis\.yml)/;
const BUILD =
  /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|tsconfig[\w.-]*\.json|vite\.config\.\w+|webpack\.config\.\w+|rollup\.config\.\w+|esbuild\.\w+|Dockerfile|docker-compose\.ya?ml|Makefile|justfile|pyproject\.toml|setup\.(?:py|cfg)|requirements[\w.-]*\.txt|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|\.nvmrc|\.node-version|\.tool-versions)$/;

export function isLockfile(p: string): boolean {
  return LOCKFILE.test(p);
}
export function isGenerated(p: string): boolean {
  return GENERATED.test(p);
}

export type PathKind = 'lock' | 'generated' | 'doc' | 'test' | 'ci' | 'build' | 'source';

export function pathKind(p: string): PathKind {
  if (LOCKFILE.test(p)) return 'lock';
  if (GENERATED.test(p)) return 'generated';
  if (CI.test(p)) return 'ci';
  if (TEST.test(p)) return 'test';
  if (DOC.test(p)) return 'doc';
  if (BUILD.test(p)) return 'build';
  return 'source';
}

// Declarations across common languages: the name is the last capture group that matched.
const DECLS: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^\s*class\s+([A-Za-z_]\w*)\s*[(:]/,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:const\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|mod)\s+([A-Za-z_]\w*)/,
  /^\s*(?:public|private|protected|internal)\s+(?:static\s+|final\s+|abstract\s+|override\s+|virtual\s+|async\s+|sealed\s+)*(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/,
  /^\s*(?:public|private|protected|internal)\s+(?:static\s+|final\s+|abstract\s+|override\s+|virtual\s+|async\s+|synchronized\s+)*[\w<>[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\([^;]*$/,
  /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/,
];

function declName(line: string): string | null {
  for (const re of DECLS) {
    const m = re.exec(line);
    if (m?.[1] && !['if', 'for', 'while', 'switch', 'return', 'new', 'else'].includes(m[1]))
      return m[1];
  }
  return null;
}

export interface SymbolChanges {
  added: string[];
  removed: string[];
  /** Declarations that appear on both sides (signature or body edits). */
  changed: string[];
  /** Function or section names git reported for the edited hunks. */
  touched: string[];
}

export function symbolChanges(file: DiffFile): SymbolChanges {
  const plus = new Set<string>();
  const minus = new Set<string>();
  const touched = new Set<string>();
  for (const h of file.hunks) {
    if (h.context) {
      const name =
        declName(h.context) ??
        h.context
          .replace(/[({].*$/, '')
          .trim()
          .split(/\s+/)
          .pop();
      if (name && name.length <= 60) touched.add(name);
    }
    for (const l of h.lines) {
      if (l[0] !== '+' && l[0] !== '-') continue;
      const n = declName(l.slice(1));
      if (n) (l[0] === '+' ? plus : minus).add(n);
    }
  }
  const changed = [...plus].filter((n) => minus.has(n));
  return {
    added: [...plus].filter((n) => !minus.has(n)),
    removed: [...minus].filter((n) => !plus.has(n)),
    changed,
    touched: [...touched].filter((n) => !plus.has(n) && !minus.has(n)),
  };
}

export interface SummaryOptions {
  /** Characters to spend on changed lines (the file list and symbols are always included). */
  budget?: number;
  /** Longest changed line shown before it is cut. */
  maxLine?: number;
}

function weightOf(f: DiffFile): number {
  if (f.binary) return 0;
  const k = pathKind(f.path);
  if (k === 'lock' || k === 'generated') return 0;
  if (k === 'doc') return 0.6;
  if (k === 'test') return 0.8;
  return 1;
}

/**
 * Split `budget` between demands with water-filling: everyone gets an equal share of what is
 * left, capped at what they asked for, until the budget or the demands run out. Weights scale
 * the shares; demand sizes are dampened by the caller.
 */
export function fairShares(demands: number[], weights: number[], budget: number): number[] {
  const share = demands.map(() => 0);
  let left = budget;
  let open = demands.map((d, i) => (d > 0 && (weights[i] ?? 0) > 0 ? i : -1)).filter((i) => i >= 0);
  while (left > 1 && open.length) {
    const wsum = open.reduce((a, i) => a + weights[i]!, 0);
    let used = 0;
    const next: number[] = [];
    for (const i of open) {
      const give = Math.min(demands[i]! - share[i]!, (left * weights[i]!) / wsum);
      share[i]! += give;
      used += give;
      if (share[i]! < demands[i]! - 0.5) next.push(i);
    }
    left -= used;
    if (used < 0.5) break;
    open = next;
  }
  return share.map((s) => Math.floor(s));
}

function statusWord(f: DiffFile): string {
  if (f.status === 'renamed') return `renamed from ${f.oldPath}`;
  if (f.status === 'copied') return `copied from ${f.oldPath}`;
  return f.status === 'modified' ? '' : f.status;
}

/** A compact text summary of a diff that fits in roughly `budget` + a few hundred characters. */
export function summarizeDiff(files: DiffFile[], opts: SummaryOptions = {}): string {
  const budget = opts.budget ?? 6000;
  const maxLine = opts.maxLine ?? 160;
  const out: string[] = [];
  const totalAdded = files.reduce((a, f) => a + f.added, 0);
  const totalRemoved = files.reduce((a, f) => a + f.removed, 0);
  out.push(
    `${files.length} file${files.length === 1 ? '' : 's'} changed, +${totalAdded} -${totalRemoved}`,
  );
  for (const f of files) {
    const kind = pathKind(f.path);
    const tags = [
      statusWord(f),
      f.binary ? 'binary' : '',
      kind === 'lock' ? 'lockfile' : '',
      kind === 'generated' ? 'generated' : '',
    ]
      .filter(Boolean)
      .join(', ');
    out.push(`  ${f.path}  +${f.added} -${f.removed}${tags ? `  (${tags})` : ''}`);
  }
  const symbols: string[] = [];
  for (const f of files) {
    if (weightOf(f) === 0) continue;
    const s = symbolChanges(f);
    const parts = [
      s.added.length ? `added ${s.added.slice(0, 8).join(', ')}` : '',
      s.removed.length ? `removed ${s.removed.slice(0, 8).join(', ')}` : '',
      s.changed.length ? `changed ${s.changed.slice(0, 8).join(', ')}` : '',
      s.touched.length ? `edited in ${s.touched.slice(0, 6).join(', ')}` : '',
    ].filter(Boolean);
    if (parts.length) symbols.push(`  ${f.path}: ${parts.join('; ')}`);
  }
  if (symbols.length) out.push('', 'Symbols:', ...symbols);

  // Changed lines, budgeted. A file's demand is the size of its +/- lines; dampen it with a
  // square root so one huge file cannot crowd out the small ones that explain the change.
  const bodies = files.map((f) =>
    f.hunks.map((h) => ({
      head: `@@ ${h.context}`.trimEnd(),
      lines: h.lines
        .filter((l) => (l[0] === '+' || l[0] === '-') && l.slice(1).trim() !== '')
        .map((l) => (l.length > maxLine ? `${l.slice(0, maxLine)}…` : l)),
    })),
  );
  const sizes = bodies.map((hs) =>
    hs.reduce((a, h) => a + h.head.length + 1 + h.lines.reduce((b, l) => b + l.length + 1, 0), 0),
  );
  const demand = sizes.map(
    (s) => Math.sqrt(s) * Math.sqrt(Math.max(1, budget / Math.max(1, files.length))),
  );
  const shares = fairShares(
    demand.map((d, i) => Math.min(d, sizes[i]!)),
    files.map(weightOf),
    budget,
  );
  // Whatever a file did not use goes to files that wanted more, in order.
  const leftover = budget - shares.reduce((a, b) => a + b, 0);
  let spare = leftover;
  for (let i = 0; i < files.length && spare > 0; i++) {
    if (weightOf(files[i]!) === 0) continue;
    const want = sizes[i]! - shares[i]!;
    if (want > 0) {
      const give = Math.min(want, spare);
      shares[i]! += give;
      spare -= give;
    }
  }
  const body: string[] = [];
  files.forEach((f, i) => {
    let left = shares[i]!;
    if (left <= 0 || bodies[i]!.length === 0) return;
    const chunk: string[] = [`--- ${f.path}`];
    let shown = 0;
    let total = 0;
    for (const h of bodies[i]!) {
      total += h.lines.length;
      if (left <= 0) continue;
      if (h.head !== '@@') chunk.push(h.head);
      for (const l of h.lines) {
        if (left - (l.length + 1) < 0) break;
        chunk.push(l);
        left -= l.length + 1;
        shown++;
      }
    }
    if (shown < total) chunk.push(`… ${total - shown} more changed lines`);
    if (shown > 0) body.push(...chunk);
  });
  if (body.length) out.push('', 'Changes:', ...body);
  return out.join('\n');
}

// ---- Type and scope guesses ------------------------------------------------------------

export interface HistoryCommit {
  subject: string;
  files: string[];
}

export interface CommitStyle {
  /** Share of recent commits that follow Conventional Commits. */
  conventional: number;
  /** Share of conventional commits that name a scope. */
  scoped: number;
  /** Share of subjects (after the type prefix) that start with a lowercase letter. */
  lowercase: number;
  /** Share of subjects that end with a period. */
  period: number;
  /** Median subject length. */
  medianLength: number;
  /** Types the project uses, most common first. */
  types: string[];
  /** A few recent subjects, as examples of the house style. */
  examples: string[];
}

const CC = /^([a-z]+)(?:\(([^)]+)\))?!?: (.+)$/;

export function commitStyle(history: HistoryCommit[]): CommitStyle {
  const subjects = history.map((h) => h.subject.trim()).filter((s) => s && !/^Merge /.test(s));
  const n = Math.max(1, subjects.length);
  const cc = subjects.map((s) => CC.exec(s)).filter((m): m is RegExpExecArray => !!m);
  const texts = subjects.map((s) => CC.exec(s)?.[3] ?? s);
  const types = new Map<string, number>();
  for (const m of cc) types.set(m[1]!, (types.get(m[1]!) ?? 0) + 1);
  const lengths = subjects.map((s) => s.length).sort((a, b) => a - b);
  return {
    conventional: cc.length / n,
    scoped: cc.length ? cc.filter((m) => m[2]).length / cc.length : 0,
    lowercase: texts.filter((t) => /^[a-z]/.test(t)).length / n,
    period: subjects.filter((s) => s.endsWith('.')).length / n,
    medianLength: lengths.length ? lengths[Math.floor(lengths.length / 2)]! : 50,
    types: [...types.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t),
    examples: subjects.slice(0, 8),
  };
}

/** A commit type that follows from the paths alone, or null when it takes reading the change. */
export function typeFromPaths(paths: string[], whitespaceOnly = false): string | null {
  if (paths.length === 0) return null;
  if (whitespaceOnly) return 'style';
  const kinds = new Set(paths.map(pathKind));
  const only = (...k: PathKind[]) => [...kinds].every((x) => k.includes(x));
  if (only('doc')) return 'docs';
  if (only('test')) return 'test';
  if (only('ci')) return 'ci';
  if (only('lock', 'build') && kinds.has('lock')) return 'build';
  return null;
}

const STRUCTURAL =
  /^(?:packages|apps|libs|services|crates|modules|plugins|cmd|internal|pkg|projects|components)\/([^/]+)\//;

/**
 * The scope this repository would use for these paths. Learned from history first: each past
 * scoped commit votes for its scope on every folder it touched, and the current paths take the
 * votes of their deepest folder with any. Falls back to the package folder (`packages/x/`).
 */
export function scopeFromPaths(paths: string[], history: HistoryCommit[]): string | null {
  if (paths.length === 0) return null;
  const votes = new Map<string, Map<string, number>>();
  for (const h of history) {
    const m = CC.exec(h.subject.trim());
    if (!m?.[2]) continue;
    const scope = m[2];
    for (const f of h.files) {
      const parts = posixPath(f).split('/');
      for (let d = 1; d <= Math.min(parts.length, 4); d++) {
        const key = parts.slice(0, d).join('/');
        const v = votes.get(key) ?? new Map<string, number>();
        v.set(scope, (v.get(scope) ?? 0) + 1);
        votes.set(key, v);
      }
    }
  }
  // Each path picks the scope that dominates its deepest voted folder; most paths must agree.
  const picks = new Map<string, number>();
  let voters = 0;
  for (const p of paths) {
    const parts = posixPath(p).split('/');
    // Inside a container like packages/, sibling packages are different scopes: votes must
    // come from the package's own folder or deeper.
    const minDepth = STRUCTURAL.test(posixPath(p)) ? 2 : 1;
    for (let d = Math.min(parts.length, 4); d >= minDepth; d--) {
      const v = votes.get(parts.slice(0, d).join('/'));
      if (!v) continue;
      const total = [...v.values()].reduce((a, b) => a + b, 0);
      const [scope, count] = [...v.entries()].sort((a, b) => b[1] - a[1])[0]!;
      if (count / total >= 0.5) {
        picks.set(scope, (picks.get(scope) ?? 0) + 1);
        voters++;
      }
      break;
    }
  }
  if (voters > 0) {
    const [best, count] = [...picks.entries()].sort((a, b) => b[1] - a[1])[0]!;
    if (count / paths.length >= 0.75) return best;
  }
  const structural = new Set(paths.map((p) => STRUCTURAL.exec(posixPath(p))?.[1] ?? null));
  if (structural.size === 1) {
    const only = [...structural][0];
    if (only) return only;
  }
  return null;
}
