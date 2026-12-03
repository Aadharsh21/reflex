/**
 * Import graphs: which files a file imports (JavaScript/TypeScript, Python, Go), resolved to
 * files in the repository, and the reverse closure "everything that depends on these changed
 * files", used to pick the tests a change can affect.
 */

const JS_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;

/** Raw import specifiers in a file (strings as written). */
export function importSpecifiers(path: string, text: string): string[] {
  const out = new Set<string>();
  if (JS_EXT.test(path)) {
    for (const m of text.matchAll(
      /(?:^|[\s;})])(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\sfrom\s+)?['"]([^'"\n]+)['"]/g,
    ))
      out.add(m[1]!);
    for (const m of text.matchAll(/\b(?:require|import)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g))
      out.add(m[1]!);
    for (const m of text.matchAll(/\bvi\.mock\s*\(\s*['"]([^'"\n]+)['"]/g)) out.add(m[1]!);
  } else if (/\.pyi?$/.test(path)) {
    for (const m of text.matchAll(/^\s*from\s+(\.*[\w.]*)\s+import\s+([^\n#]+)/gm)) {
      const base = m[1]!;
      // "from . import a, b" names modules; "from .x import y" names x.
      if (/^\.+$/.test(base))
        for (const n of m[2]!.replace(/[()]/g, '').split(','))
          out.add(`${base}${n.trim().split(/\s+/)[0]}`);
      else out.add(base);
    }
    for (const m of text.matchAll(/^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm))
      for (const n of m[1]!.split(',')) out.add(n.trim());
  } else if (path.endsWith('.go')) {
    for (const m of text.matchAll(/^import\s+(?:\w+\s+)?"([^"]+)"/gm)) out.add(m[1]!);
    for (const block of text.matchAll(/^import\s*\(([\s\S]*?)\)/gm))
      for (const m of block[1]!.matchAll(/"([^"]+)"/g)) out.add(m[1]!);
  }
  return [...out];
}

export interface ResolveContext {
  /** Every file in the repository (POSIX paths relative to the root). */
  files: Set<string>;
  /** tsconfig `paths`: "@/*" → ["src/*"]. */
  aliases?: Record<string, string[]>;
  /** Workspace package name → its folder: "@reflex/core" → "packages/core". */
  packages?: Record<string, string>;
  /** Go module path from go.mod. */
  goModule?: string | null;
}

const JS_TRY = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
  '/index.mjs',
];

function normalize(p: string): string {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

function tryJs(base: string, files: Set<string>): string | null {
  const b = normalize(base);
  for (const ext of JS_TRY) {
    // The repository root itself ("require('..')" from test/) has no leading folder.
    const c = (b + ext).replace(/^\//, '');
    if (c && files.has(c)) return c;
  }
  // TypeScript ESM imports name the compiled file: "./x.js" means "./x.ts".
  const m = /^(.*)\.(m|c)?jsx?$/.exec(b);
  if (m)
    for (const ext of [`.${m[2] ?? ''}ts`, '.tsx']) if (files.has(m[1] + ext)) return m[1] + ext;
  return null;
}

/** The repository file(s) an import refers to; empty for packages outside the repo. */
export function resolveImport(from: string, spec: string, ctx: ResolveContext): string[] {
  const { files } = ctx;
  if (JS_EXT.test(from)) {
    if (spec.startsWith('.')) {
      const hit = tryJs(`${dirOf(from)}/${spec}`, files);
      return hit ? [hit] : [];
    }
    for (const [alias, targets] of Object.entries(ctx.aliases ?? {})) {
      const star = alias.endsWith('*');
      const prefix = star ? alias.slice(0, -1) : alias;
      if (star ? !spec.startsWith(prefix) : spec !== alias) continue;
      const rest = star ? spec.slice(prefix.length) : '';
      for (const t of targets) {
        const hit = tryJs(t.replace('*', rest), files);
        if (hit) return [hit];
      }
    }
    for (const [name, dir] of Object.entries(ctx.packages ?? {})) {
      if (spec !== name && !spec.startsWith(`${name}/`)) continue;
      const sub = spec.slice(name.length).replace(/^\//, '');
      for (const base of sub
        ? [`${dir}/src/${sub}`, `${dir}/${sub}`]
        : [`${dir}/src/index`, `${dir}/index`, `${dir}/src/main`]) {
        const hit = tryJs(base, files);
        if (hit) return [hit];
      }
    }
    return [];
  }
  if (/\.pyi?$/.test(from)) {
    const dots = /^\.*/.exec(spec)![0].length;
    const mod = spec.slice(dots).replace(/\./g, '/');
    const bases: string[] = [];
    if (dots > 0) {
      let d = dirOf(from);
      for (let i = 1; i < dots; i++) d = dirOf(d);
      bases.push(d);
    } else bases.push('', 'src', dirOf(from));
    for (const b of bases) {
      const p = normalize(b ? `${b}/${mod}` : mod);
      if (!p) continue;
      for (const cand of [`${p}.py`, `${p}/__init__.py`, `${p}.pyi`])
        if (files.has(cand)) return [cand];
    }
    return [];
  }
  if (
    from.endsWith('.go') &&
    ctx.goModule &&
    (spec === ctx.goModule || spec.startsWith(`${ctx.goModule}/`))
  ) {
    // Go imports packages: every non-test file of that folder.
    const dir = spec.slice(ctx.goModule.length).replace(/^\//, '');
    return [...files].filter(
      (f) => f.endsWith('.go') && !f.endsWith('_test.go') && dirOf(f) === dir,
    );
  }
  return [];
}

/** file → files it imports. */
export type ImportGraph = Map<string, Set<string>>;

export function buildImportGraph(
  sources: { path: string; text: string }[],
  ctx: ResolveContext,
): ImportGraph {
  const g: ImportGraph = new Map();
  for (const s of sources) {
    const deps = new Set<string>();
    for (const spec of importSpecifiers(s.path, s.text))
      for (const r of resolveImport(s.path, spec, ctx)) if (r !== s.path) deps.add(r);
    // A Go file belongs to its package: the other files of the folder count as imported.
    if (s.path.endsWith('.go'))
      for (const f of ctx.files)
        if (
          f !== s.path &&
          f.endsWith('.go') &&
          !f.endsWith('_test.go') &&
          dirOf(f) === dirOf(s.path)
        )
          deps.add(f);
    g.set(s.path, deps);
  }
  return g;
}

/** Every file that depends on any of `changed`, directly or through others, plus `changed`. */
export function dependents(graph: ImportGraph, changed: string[]): Set<string> {
  const reverse = new Map<string, Set<string>>();
  for (const [file, deps] of graph)
    for (const d of deps) {
      const s = reverse.get(d) ?? new Set<string>();
      s.add(file);
      reverse.set(d, s);
    }
  const seen = new Set<string>(changed);
  const queue = [...changed];
  while (queue.length) {
    const f = queue.pop()!;
    for (const user of reverse.get(f) ?? []) {
      if (seen.has(user)) continue;
      seen.add(user);
      queue.push(user);
    }
  }
  return seen;
}

/** tsconfig.json `compilerOptions.paths`, read leniently (comments and trailing commas allowed). */
export function tsconfigAliases(text: string): Record<string, string[]> {
  try {
    const clean = text
      .replace(
        /("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
        (_, str: string | undefined) => str ?? '',
      )
      .replace(/,\s*([}\]])/g, '$1');
    const json = JSON.parse(clean) as {
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
    };
    const base = (json.compilerOptions?.baseUrl ?? '.').replace(/^\.\/?/, '').replace(/\/$/, '');
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(json.compilerOptions?.paths ?? {}))
      out[k] = v.map((t) => normalize(base ? `${base}/${t}` : t.replace(/^\.\//, '')));
    return out;
  } catch {
    return {};
  }
}

/**
 * Workspace package name → folder, from the repository's package.json files (the root's own
 * name included only when it is imported by name, which is rare, so it is skipped).
 */
export function workspacePackages(
  manifests: { path: string; text: string }[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of manifests) {
    if (
      !m.path.endsWith('package.json') ||
      m.path === 'package.json' ||
      m.path.includes('node_modules/')
    )
      continue;
    try {
      const name = (JSON.parse(m.text) as { name?: unknown }).name;
      if (typeof name === 'string' && name) out[name] = dirOf(m.path);
    } catch {}
  }
  return out;
}

/** The module path declared in go.mod. */
export function goModulePath(text: string): string | null {
  return /^\s*module\s+(\S+)/m.exec(text)?.[1] ?? null;
}
