/**
 * A ranked map of a repository's code: each file's definitions (functions, classes, methods,
 * types) with their signatures, the files ordered by PageRank over a "file A uses a name that
 * file B defines" graph, cut to a size budget. The same idea Aider uses for its repo map, here
 * with per-language patterns instead of a parser, so it needs nothing installed.
 */

import { pathKind } from './diffsum.ts';

const AUXILIARY =
  /(?:^|\/)(?:examples?|samples?|demos?|playgrounds?|fixtures?|benchmarks?|benchsuite|e2e)\//i;
/**
 * Tests, examples, demos, fixtures and benchmarks: their use of a name says less about its
 * importance than use by the product's own code, and they are rarely what someone looks for.
 */
export function isAuxiliary(path: string): boolean {
  return pathKind(path) === 'test' || AUXILIARY.test(path);
}

import { clip } from './text.ts';

export type SymbolKind = 'function' | 'class' | 'method' | 'type' | 'const' | 'module';

export interface SymbolDef {
  name: string;
  kind: SymbolKind;
  line: number;
  signature: string;
  exported: boolean;
  /** Nested inside a class or type (a method). */
  member: boolean;
}

export interface FileSymbols {
  path: string;
  defs: SymbolDef[];
  /** Identifier → how often it appears in the file. */
  idents: Map<string, number>;
}

interface Pattern {
  re: RegExp;
  kind: SymbolKind;
  /** Capture group holding the name. */
  name: number;
  exported: (m: RegExpExecArray, name: string) => boolean;
  member?: (m: RegExpExecArray) => boolean;
}

const CONTROL = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'new',
  'function',
  'else',
  'do',
  'try',
  'with',
  'await',
  'typeof',
  'super',
  'constructor',
]);
const indented = (m: RegExpExecArray) => (m[1] ?? '').length > 0;

const JS: Pattern[] = [
  {
    re: /^(\s*)(export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    kind: 'function',
    name: 3,
    exported: (m) => !!m[2],
  },
  {
    re: /^(\s*)(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    kind: 'class',
    name: 3,
    exported: (m) => !!m[2],
  },
  {
    re: /^(\s*)(export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
    kind: 'type',
    name: 3,
    exported: (m) => !!m[2],
  },
  {
    re: /^(\s*)(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
    kind: 'function',
    name: 3,
    exported: (m) => !!m[2],
  },
  {
    // CommonJS: exports.name = ..., module.exports.name = ...
    re: /^()((?:module\.)?exports\.)([A-Za-z_$][\w$]*)\s*=(?!=)/,
    kind: 'function',
    name: 3,
    exported: () => true,
  },
  {
    // Methods assigned to an object or prototype: res.send = function send(...), Foo.prototype.x = ...
    re: /^()([A-Za-z_$][\w$]*(?:\.prototype)?)\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/,
    kind: 'method',
    name: 3,
    exported: () => true,
    member: () => true,
  },
  {
    re: /^(\s*)(export\s+)(?:const|let)\s+([A-Za-z_$][\w$]*)/,
    kind: 'const',
    name: 3,
    exported: () => true,
  },
  {
    re: /^(\s+)(?:(?:public|private|protected|static|readonly|async|override|get|set|abstract)\s+)*\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\(([^)]*)\)\s*(?::\s*[^{;=]+)?\{\s*$/,
    kind: 'method',
    name: 2,
    exported: (m) => !/^\s*(?:private|protected)\b/.test(m[0]),
    member: () => true,
  },
];
const PY: Pattern[] = [
  {
    re: /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
    kind: 'function',
    name: 2,
    exported: (_, n) => !n.startsWith('_'),
    member: indented,
  },
  {
    re: /^(\s*)class\s+([A-Za-z_]\w*)/,
    kind: 'class',
    name: 2,
    exported: (_, n) => !n.startsWith('_'),
    member: indented,
  },
];
const GO: Pattern[] = [
  {
    re: /^func\s+\((?:\w+\s+)?\*?(\w+)(?:\[[^\]]*\])?\)\s+([A-Za-z_]\w*)\s*[([]/,
    kind: 'method',
    name: 2,
    exported: (_, n) => /^[A-Z]/.test(n),
    member: () => true,
  },
  {
    re: /^func\s+([A-Za-z_]\w*)\s*[([]/,
    kind: 'function',
    name: 1,
    exported: (_, n) => /^[A-Z]/.test(n),
  },
  {
    re: /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/,
    kind: 'type',
    name: 1,
    exported: (_, n) => /^[A-Z]/.test(n),
  },
];
const RUST: Pattern[] = [
  {
    re: /^(\s*)(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:const\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/,
    kind: 'function',
    name: 3,
    exported: (m) => !!m[2],
    member: indented,
  },
  {
    re: /^(\s*)(pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union)\s+([A-Za-z_]\w*)/,
    kind: 'type',
    name: 3,
    exported: (m) => !!m[2],
  },
  {
    re: /^(\s*)(pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*\{/,
    kind: 'module',
    name: 3,
    exported: (m) => !!m[2],
  },
];
const JVM: Pattern[] = [
  {
    re: /^(\s*)((?:public|internal|private|protected|abstract|final|static|sealed|data|open|partial|inner)\s+)*(?:class|interface|enum|record|struct|object)\s+([A-Za-z_]\w*)/,
    kind: 'class',
    name: 3,
    exported: (m) => !/\bprivate\b/.test(m[0]),
    member: indented,
  },
  {
    re: /^(\s*)((?:public|private|internal|protected|override|suspend|inline|open|abstract)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/,
    kind: 'function',
    name: 3,
    exported: (m) => !/\bprivate\b/.test(m[0]),
    member: indented,
  },
  {
    re: /^(\s+)((?:public|private|protected|internal|static|final|abstract|override|virtual|async|synchronized)\s+)+[\w<>[\],.?\s]*?\b([A-Za-z_]\w*)\s*\([^;]*$/,
    kind: 'method',
    name: 3,
    exported: (m) => /\b(?:public|internal)\b/.test(m[0]),
    member: () => true,
  },
];
const RUBY: Pattern[] = [
  {
    re: /^(\s*)def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/,
    kind: 'function',
    name: 2,
    exported: () => true,
    member: indented,
  },
  { re: /^(\s*)(?:class|module)\s+([A-Z][\w:]*)/, kind: 'class', name: 2, exported: () => true },
];
const PHP: Pattern[] = [
  {
    re: /^(\s*)(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+([A-Za-z_]\w*)/,
    kind: 'function',
    name: 2,
    exported: (m) => !/\bprivate\b/.test(m[0]),
    member: indented,
  },
  {
    re: /^(\s*)(?:(?:abstract|final)\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/,
    kind: 'class',
    name: 2,
    exported: () => true,
  },
];

function patternsFor(path: string): Pattern[] | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'vue', 'svelte'].includes(ext))
    return JS;
  if (ext === 'py' || ext === 'pyi') return PY;
  if (ext === 'go') return GO;
  if (ext === 'rs') return RUST;
  if (['java', 'kt', 'kts', 'cs', 'scala'].includes(ext)) return JVM;
  if (ext === 'rb') return RUBY;
  if (ext === 'php') return PHP;
  return null;
}

/** A declaration line without its body, trimmed and shortened. */
function signatureOf(line: string): string {
  return clip(
    line
      .trim()
      .replace(/\s*\{\s*$/, '')
      .replace(/\s*=>\s*\{?\s*$/, ' =>')
      .replace(/:\s*$/, '')
      .replace(/\s+/g, ' '),
    140,
  );
}

/** Definitions and identifier counts of one file. Files of unknown languages give no defs. */
export function extractSymbols(path: string, text: string): FileSymbols {
  const idents = new Map<string, number>();
  for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) idents.set(m[0], (idents.get(m[0]) ?? 0) + 1);
  const pats = patternsFor(path);
  const defs: SymbolDef[] = [];
  const topLevel = new Set<number>();
  if (pats) {
    const lines = text.split(/\r?\n/);
    let inBlockComment = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (inBlockComment) {
        if (line.includes('*/')) inBlockComment = false;
        continue;
      }
      if (/^\s*\/\*/.test(line) && !line.includes('*/')) {
        inBlockComment = true;
        continue;
      }
      if (/^\s*(?:\/\/|#|\*)/.test(line) && !/^\s*#\[/.test(line)) continue;
      for (const p of pats) {
        const m = p.re.exec(line);
        if (!m) continue;
        const name = m[p.name]!;
        if (CONTROL.has(name)) break;
        if (!/^\s/.test(line)) topLevel.add(defs.length);
        defs.push({
          name,
          kind: p.kind,
          line: i + 1,
          signature: signatureOf(line),
          exported: p.exported(m, name),
          member: p.member?.(m) ?? false,
        });
        break;
      }
    }
  }
  // A CommonJS module (module.exports, no ESM export) exports what it defines at the top level.
  if (pats === JS && !/^\s*export\s/m.test(text) && /\b(?:module\.)?exports\b/.test(text))
    defs.forEach((d, i) => {
      if (topLevel.has(i) && !d.member) d.exported = true;
    });
  return { path, defs, idents };
}

/** Names too generic to link files by (they would connect everything to everything). */
const GENERIC = new Set([
  'main',
  'init',
  'run',
  'get',
  'set',
  'test',
  'it',
  'describe',
  'setup',
  'teardown',
  'toString',
  'render',
  'handler',
  'default',
  'index',
  'config',
  'options',
  'props',
  'Props',
  'State',
  'Error',
  'value',
  'name',
  'data',
  'type',
  'id',
  'self',
  'this',
  'new',
  'call',
  'apply',
  'update',
  'create',
  'delete',
  'close',
  'open',
  'start',
  'stop',
  'load',
  'save',
  'parse',
  'format',
]);

export interface RankedFile {
  path: string;
  rank: number;
  /** Definitions worth showing, with how many other non-test files use each name. */
  defs: { def: SymbolDef; usedBy: number }[];
}

export interface PageRankOptions {
  damping?: number;
  iterations?: number;
  /** Files to favor (the random surfer restarts there more often): recently changed files. */
  focus?: string[];
}

/**
 * PageRank over a weighted directed graph given as adjacency maps. Ranks sum to 1; nodes with
 * no outgoing weight spread their rank over the restart distribution.
 */
export function pageRank(
  nodes: string[],
  edges: Map<string, Map<string, number>>,
  opts: PageRankOptions = {},
): Map<string, number> {
  const d = opts.damping ?? 0.85;
  const n = nodes.length;
  const rank = new Map<string, number>();
  if (n === 0) return rank;
  const focus = new Set((opts.focus ?? []).filter((f) => nodes.includes(f)));
  const restart = new Map(
    nodes.map((v) => [
      v,
      focus.size ? (focus.has(v) ? 0.5 / focus.size + 0.5 / n : 0.5 / n) : 1 / n,
    ]),
  );
  for (const v of nodes) rank.set(v, 1 / n);
  const outWeight = new Map<string, number>();
  for (const v of nodes) {
    let s = 0;
    for (const w of edges.get(v)?.values() ?? []) s += w;
    outWeight.set(v, s);
  }
  for (let it = 0; it < (opts.iterations ?? 40); it++) {
    let dangling = 0;
    for (const v of nodes) if (!outWeight.get(v)) dangling += rank.get(v)!;
    const next = new Map(nodes.map((v) => [v, (1 - d + d * dangling) * restart.get(v)!]));
    for (const v of nodes) {
      const out = outWeight.get(v)!;
      if (!out) continue;
      const r = rank.get(v)!;
      for (const [u, w] of edges.get(v)!) next.set(u, next.get(u)! + (d * r * w) / out);
    }
    for (const v of nodes) rank.set(v, next.get(v)!);
  }
  return rank;
}

/** Rank files by how much the rest of the code depends on what they define. */
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export function rankFiles(files: FileSymbols[], opts: PageRankOptions = {}): RankedFile[] {
  const memberCount = new Map<string, number>();
  for (const f of files)
    for (const d of f.defs)
      if (d.member) memberCount.set(d.name, (memberCount.get(d.name) ?? 0) + 1);
  const definedIn = new Map<string, Set<string>>();
  for (const f of files)
    for (const d of f.defs) {
      // Other files can only refer to exported names (Go's unexported ones are handled below).
      if (d.name.length < 3 || GENERIC.has(d.name) || !d.exported) continue;
      // Method names collide with every library's (add, push, emit): only distinctive ones count.
      if (d.member && (d.name.length < 5 || memberCount.get(d.name)! > 1)) continue;
      const s = definedIn.get(d.name) ?? new Set<string>();
      s.add(f.path);
      definedIn.set(d.name, s);
    }
  // A name defined in many files is ambiguous; it says little about which one is meant.
  for (const [name, where] of definedIn) if (where.size > 5) definedIn.delete(name);
  // Go: unexported names are shared by the files of one folder (one package).
  const goPackage = new Map<string, Set<string>>();
  for (const f of files)
    if (f.path.endsWith('.go'))
      for (const d of f.defs) {
        if (d.exported || d.name.length < 3 || GENERIC.has(d.name)) continue;
        const key = `${dirOf(f.path)}\0${d.name}`;
        const s = goPackage.get(key) ?? new Set<string>();
        s.add(f.path);
        goPackage.set(key, s);
      }

  const edges = new Map<string, Map<string, number>>();
  const usedBy = new Map<string, Set<string>>();
  for (const f of files) {
    const out = new Map<string, number>();
    // Tests use everything they test; that says less about importance than use by real code.
    const isTest = isAuxiliary(f.path);
    const weight = isTest ? 0.25 : 1;
    for (const [ident, count] of f.idents) {
      const where =
        definedIn.get(ident) ??
        (f.path.endsWith('.go') ? goPackage.get(`${dirOf(f.path)}\0${ident}`) : undefined);
      if (!where) continue;
      for (const target of where) {
        if (target === f.path) continue;
        out.set(target, (out.get(target) ?? 0) + (weight * Math.sqrt(count)) / where.size);
        if (isTest) continue;
        const key = `${target}\0${ident}`;
        const u = usedBy.get(key) ?? new Set<string>();
        u.add(f.path);
        usedBy.set(key, u);
      }
    }
    edges.set(f.path, out);
  }
  const ranks = pageRank(
    files.map((f) => f.path),
    edges,
    opts,
  );
  return files
    .map((f) => ({
      path: f.path,
      rank: ranks.get(f.path) ?? 0,
      defs: f.defs.map((def) => ({ def, usedBy: usedBy.get(`${f.path}\0${def.name}`)?.size ?? 0 })),
    }))
    .sort((a, b) => b.rank - a.rank || (a.path < b.path ? -1 : 1));
}

export interface MapOptions {
  /** Characters to fill (about 4 characters per token). */
  budget?: number;
  /** Most definitions listed per file. */
  perFile?: number;
  /** Also list test files (they always count as users of other files' names). */
  tests?: boolean;
}

/** The text of the map: files in rank order with their most-used definitions, within budget. */
export function renderRepoMap(
  ranked: RankedFile[],
  opts: MapOptions = {},
): { text: string; files: number; omitted: number } {
  const budget = opts.budget ?? 8000;
  const perFile = opts.perFile ?? 10;
  const out: string[] = [];
  let used = 0;
  let files = 0;
  const listable = ranked.filter((r) => r.defs.length > 0 && (opts.tests || !isAuxiliary(r.path)));
  for (const r of listable) {
    // Top-level names first by use; members only under a listed container.
    const top = r.defs
      .filter((d) => !d.def.member && (d.def.exported || d.usedBy > 0))
      .sort((a, b) => b.usedBy - a.usedBy || a.def.line - b.def.line)
      .slice(0, perFile);
    const members = r.defs
      .filter((d) => d.def.member && d.def.exported && d.usedBy > 0)
      .sort((a, b) => b.usedBy - a.usedBy)
      .slice(0, Math.max(0, perFile - top.length));
    const shown = [...top, ...members].sort((a, b) => a.def.line - b.def.line);
    if (shown.length === 0) continue;
    const block = [
      r.path,
      ...shown.map(
        (d) =>
          `${d.def.member ? '    ' : '  '}${d.def.signature}${d.usedBy > 1 ? `  (used in ${d.usedBy} files)` : ''}`,
      ),
    ];
    const size = block.reduce((a, l) => a + l.length + 1, 0);
    if (used + size > budget && files > 0) break;
    out.push(...block);
    used += size;
    files++;
  }
  return { text: out.join('\n'), files, omitted: listable.length - files };
}
