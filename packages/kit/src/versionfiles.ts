/**
 * Find and change a project's version in its manifest files, editing only the characters of
 * the version itself so formatting, key order and comments stay exactly as they were.
 */

export interface Span {
  start: number;
  end: number;
}

export interface VersionHit {
  version: string;
  spans: Span[];
}

/** Replace every span with `next` (spans must not overlap). */
export function replaceSpans(text: string, spans: Span[], next: string): string {
  let out = text;
  for (const s of [...spans].sort((a, b) => b.start - a.start))
    out = out.slice(0, s.start) + next + out.slice(s.end);
  return out;
}

// ---- JSON ------------------------------------------------------------------------------

type JsonPath = (string | number)[];

/**
 * Spans of the string values at the given paths, found by a small parser that keeps offsets
 * (JSON.parse loses them). Returns null for text that is not valid JSON.
 */
export function jsonStringSpans(
  text: string,
  paths: JsonPath[],
): Map<string, Span & { value: string }> | null {
  const wanted = new Set(paths.map((p) => JSON.stringify(p)));
  const found = new Map<string, Span & { value: string }>();
  let i = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  const str = (): Span & { value: string } => {
    if (text[i] !== '"') throw new Error('string expected');
    const start = ++i;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) throw new Error('unterminated string');
    const end = i++;
    return { start, end, value: JSON.parse(text.slice(start - 1, end + 1)) as string };
  };
  const value = (path: JsonPath): void => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      ws();
      if (text[i] === '}') {
        i++;
        return;
      }
      for (;;) {
        ws();
        const key = str().value;
        ws();
        if (text[i++] !== ':') throw new Error(': expected');
        value([...path, key]);
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i++] !== '}') throw new Error('} expected');
        return;
      }
    }
    if (c === '[') {
      i++;
      ws();
      if (text[i] === ']') {
        i++;
        return;
      }
      for (let k = 0; ; k++) {
        value([...path, k]);
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i++] !== ']') throw new Error('] expected');
        return;
      }
    }
    if (c === '"') {
      const s = str();
      const key = JSON.stringify(path);
      if (wanted.has(key)) found.set(key, s);
      return;
    }
    const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 64));
    if (!m) throw new Error('value expected');
    i += m[0].length;
  };
  try {
    if (text.charCodeAt(0) === 0xfeff) i = 1;
    value([]);
    ws();
    if (i !== text.length) return null;
    return found;
  } catch {
    return null;
  }
}

function jsonVersion(text: string, paths: JsonPath[]): VersionHit | null {
  const spans = jsonStringSpans(text, paths);
  if (!spans || spans.size === 0) return null;
  const first = spans.get(JSON.stringify(paths[0])) ?? [...spans.values()][0]!;
  return {
    version: first.value,
    spans: [...spans.values()].filter((s) => s.value === first.value),
  };
}

// ---- TOML (just enough: tables, array tables, string keys) -----------------------------

interface TomlLine {
  table: string;
  /** Index of the array-table block (`[[package]]`), or -1. */
  block: number;
  start: number;
  text: string;
}

function tomlLines(text: string): TomlLine[] {
  const out: TomlLine[] = [];
  let table = '';
  let block = -1;
  let offset = 0;
  let blocks = 0;
  for (const line of text.split('\n')) {
    const arr = /^\s*\[\[\s*([^\]]+?)\s*\]\]/.exec(line);
    const tab = /^\s*\[\s*([^\]]+?)\s*\]/.exec(line);
    if (arr) {
      table = arr[1]!;
      block = blocks++;
    } else if (tab) {
      table = tab[1]!;
      block = -1;
    }
    out.push({ table, block, start: offset, text: line });
    offset += line.length + 1;
  }
  return out;
}

function tomlKeySpan(line: TomlLine, key: string): (Span & { value: string }) | null {
  const m = new RegExp(`^(\\s*${key.replace(/\./g, '\\.')}\\s*=\\s*)(["'])([^"'\\n]*)\\2`).exec(
    line.text,
  );
  if (!m) return null;
  const start = line.start + m[1]!.length + 1;
  return { start, end: start + m[3]!.length, value: m[3]! };
}

function tomlVersion(text: string, table: string): VersionHit | null {
  for (const l of tomlLines(text)) {
    if (l.table !== table || l.block !== -1) continue;
    const s = tomlKeySpan(l, 'version');
    if (s) return { version: s.value, spans: [s] };
  }
  return null;
}

/** `version` of the `[[package]]` block whose `name` matches, in Cargo.lock and uv.lock. */
function lockPackageVersion(text: string, name: string): VersionHit | null {
  const lines = tomlLines(text).filter((l) => l.table === 'package' && l.block >= 0);
  const byBlock = new Map<number, TomlLine[]>();
  for (const l of lines) byBlock.set(l.block, [...(byBlock.get(l.block) ?? []), l]);
  for (const block of byBlock.values()) {
    const n = block.map((l) => tomlKeySpan(l, 'name')).find(Boolean);
    if (n?.value !== name) continue;
    // uv.lock lists dependencies by name too; the project itself has a local source.
    const sourceLine = block.find((l) => /^\s*source\s*=/.test(l.text));
    if (sourceLine && !/(?:editable|virtual)\s*=\s*"\."/.test(sourceLine.text)) continue;
    const v = block.map((l) => tomlKeySpan(l, 'version')).find(Boolean);
    if (v) return { version: v.value, spans: [v] };
  }
  return null;
}

/** `name` in a TOML table (to find the project's own entry in a lockfile). */
export function tomlString(text: string, table: string, key: string): string | null {
  for (const l of tomlLines(text)) {
    if (l.table !== table || l.block !== -1) continue;
    const s = tomlKeySpan(l, key);
    if (s) return s.value;
  }
  return null;
}

// ---- Others ----------------------------------------------------------------------------

function regexVersion(text: string, re: RegExp): VersionHit | null {
  const m = re.exec(text);
  if (!m || m.index === undefined) return null;
  const v = m[2]!;
  const start = m.index + m[1]!.length;
  return { version: v, spans: [{ start, end: start + v.length }] };
}

/** Mask nested blocks of an XML document so only the top level matches. */
function maskXml(text: string, tags: string[]): string {
  let out = text;
  for (const t of tags) {
    out = out.replace(new RegExp(`<${t}\\b[\\s\\S]*?</${t}>`, 'g'), (m) => ' '.repeat(m.length));
  }
  return out;
}

export type VersionKind =
  | 'package.json'
  | 'package-lock.json'
  | 'pyproject.toml'
  | 'Cargo.toml'
  | 'Cargo.lock'
  | 'uv.lock'
  | 'csproj'
  | 'pom.xml'
  | 'gradle'
  | 'gradle.properties'
  | 'setup.cfg'
  | 'setup.py'
  | 'python-module'
  | 'VERSION'
  | 'deno.json';

/** What kind of version file a path is, by name. */
export function versionKind(path: string): VersionKind | null {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? '';
  if (name === 'package.json') return 'package.json';
  if (name === 'package-lock.json' || name === 'npm-shrinkwrap.json') return 'package-lock.json';
  if (name === 'pyproject.toml') return 'pyproject.toml';
  if (name === 'Cargo.toml') return 'Cargo.toml';
  if (name === 'Cargo.lock') return 'Cargo.lock';
  if (name === 'uv.lock') return 'uv.lock';
  if (/\.(?:cs|fs|vb)proj$/.test(name) || name === 'Directory.Build.props') return 'csproj';
  if (name === 'pom.xml') return 'pom.xml';
  if (name === 'build.gradle' || name === 'build.gradle.kts') return 'gradle';
  if (name === 'gradle.properties') return 'gradle.properties';
  if (name === 'setup.cfg') return 'setup.cfg';
  if (name === 'setup.py') return 'setup.py';
  if (name === 'deno.json' || name === 'deno.jsonc' || name === 'jsr.json') return 'deno.json';
  if (/^(?:VERSION|version)(?:\.txt)?$/.test(name)) return 'VERSION';
  if (name.endsWith('.py')) return 'python-module';
  return null;
}

/**
 * The version in a file, with the spans to edit. `packageName` picks the project's own entry
 * in lockfiles that list many packages.
 */
export function findVersion(path: string, text: string, packageName?: string): VersionHit | null {
  const kind = versionKind(path);
  switch (kind) {
    case 'package.json':
    case 'deno.json':
      return jsonVersion(text, [['version']]);
    case 'package-lock.json':
      return jsonVersion(text, [['version'], ['packages', '', 'version']]);
    case 'pyproject.toml':
      return tomlVersion(text, 'project') ?? tomlVersion(text, 'tool.poetry');
    case 'Cargo.toml':
      return tomlVersion(text, 'package') ?? tomlVersion(text, 'workspace.package');
    case 'Cargo.lock':
    case 'uv.lock':
      return packageName ? lockPackageVersion(text, packageName) : null;
    case 'csproj':
      return regexVersion(text, /(<(?:Version|VersionPrefix)>\s*)([^<\s]+)/);
    case 'pom.xml':
      return regexVersion(
        maskXml(text, [
          'parent',
          'dependencies',
          'dependencyManagement',
          'build',
          'profiles',
          'plugins',
          'reporting',
        ]),
        /(<version>\s*)([^<\s]+)/,
      );
    case 'gradle':
      return regexVersion(text, /(^version\s*=?\s*['"])([^'"\n]+)/m);
    case 'gradle.properties':
      return regexVersion(text, /(^version\s*=\s*)(\S+)/m);
    case 'setup.cfg': {
      const lines = tomlLines(text).filter((l) => l.table === 'metadata');
      for (const l of lines) {
        const m = /^(\s*version\s*=\s*)(\S+)\s*$/.exec(l.text);
        if (m && !m[2]!.startsWith('attr:') && !m[2]!.startsWith('file:')) {
          const start = l.start + m[1]!.length;
          return { version: m[2]!, spans: [{ start, end: start + m[2]!.length }] };
        }
      }
      return null;
    }
    case 'setup.py':
      return regexVersion(text, /(\bversion\s*=\s*['"])([^'"\n]+)/);
    case 'python-module':
      return regexVersion(text, /(^__version__\s*(?::\s*str\s*)?=\s*['"])([^'"\n]+)/m);
    case 'VERSION': {
      const m = /^(\s*)(\S+)\s*$/.exec(text);
      if (!m) return null;
      return { version: m[2]!, spans: [{ start: m[1]!.length, end: m[1]!.length + m[2]!.length }] };
    }
    default:
      return null;
  }
}

/** True when `pyproject.toml` declares the version as dynamic (set by the build tool). */
export function isDynamicPythonVersion(pyproject: string): boolean {
  const lines = tomlLines(pyproject).filter((l) => l.table === 'project');
  const joined = lines.map((l) => l.text).join('\n');
  return /^\s*dynamic\s*=\s*\[[^\]]*["']version["']/m.test(joined);
}

/** Where a dynamic Python version lives: hatch `path`, or setuptools `attr = "pkg.__version__"`. */
export function pythonVersionSource(pyproject: string): string | null {
  const hatch = tomlString(pyproject, 'tool.hatch.version', 'path');
  if (hatch) return hatch;
  const lines = tomlLines(pyproject).filter((l) => l.table === 'tool.setuptools.dynamic');
  for (const l of lines) {
    const m = /^\s*version\s*=\s*\{\s*attr\s*=\s*["']([\w.]+)\.__version__["']/.exec(l.text);
    if (m) return `${m[1]!.replace(/\./g, '/')}/__init__.py`;
  }
  return null;
}

/** Manifest files, most authoritative first; lockfiles follow their manifest. */
export const VERSION_MANIFESTS = [
  'package.json',
  'pyproject.toml',
  'Cargo.toml',
  'deno.json',
  'jsr.json',
  'pom.xml',
  'build.gradle.kts',
  'build.gradle',
  'gradle.properties',
  'Directory.Build.props',
  'setup.cfg',
  'setup.py',
  'VERSION',
  'version.txt',
];
export const VERSION_LOCKFILES = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'Cargo.lock',
  'uv.lock',
];
