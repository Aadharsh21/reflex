/** Languages by file extension, for layout summaries and symbol extraction. */

const BY_EXT: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  vue: 'Vue',
  svelte: 'Svelte',
  astro: 'Astro',
  py: 'Python',
  pyi: 'Python',
  go: 'Go',
  rs: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  kts: 'Kotlin',
  scala: 'Scala',
  cs: 'C#',
  fs: 'F#',
  rb: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  m: 'Objective-C',
  c: 'C',
  h: 'C',
  cc: 'C++',
  cpp: 'C++',
  cxx: 'C++',
  hpp: 'C++',
  dart: 'Dart',
  ex: 'Elixir',
  exs: 'Elixir',
  erl: 'Erlang',
  hs: 'Haskell',
  lua: 'Lua',
  r: 'R',
  jl: 'Julia',
  sql: 'SQL',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  ps1: 'PowerShell',
  html: 'HTML',
  css: 'CSS',
  scss: 'CSS',
  sass: 'CSS',
  less: 'CSS',
  md: 'Markdown',
  mdx: 'Markdown',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  ipynb: 'Notebook',
};

/** Languages whose files hold code (not docs, data or config). */
const CODE = new Set([
  'TypeScript',
  'JavaScript',
  'Vue',
  'Svelte',
  'Astro',
  'Python',
  'Go',
  'Rust',
  'Java',
  'Kotlin',
  'Scala',
  'C#',
  'F#',
  'Ruby',
  'PHP',
  'Swift',
  'Objective-C',
  'C',
  'C++',
  'Dart',
  'Elixir',
  'Erlang',
  'Haskell',
  'Lua',
  'R',
  'Julia',
  'SQL',
  'Shell',
  'PowerShell',
]);

export function languageOf(path: string): string | null {
  const m = /\.([A-Za-z0-9]+)$/.exec(path);
  if (!m) return /(?:^|\/)(?:Dockerfile|Makefile|justfile)$/.test(path) ? 'Build' : null;
  return BY_EXT[m[1]!.toLowerCase()] ?? null;
}

export function isCode(path: string): boolean {
  const l = languageOf(path);
  return l !== null && CODE.has(l);
}

/**
 * The area a path belongs to, for grouping changes: the package folder in a monorepo
 * (`packages/router`), else the first folder (`src`), else the root.
 */
export function areaOf(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  if (parts.length === 1) return '(root)';
  if (
    /^(?:packages|apps|libs|services|crates|modules|plugins|cmd|internal|pkg|projects|components)$/.test(
      parts[0]!,
    ) &&
    parts.length > 2
  )
    return `${parts[0]}/${parts[1]}`;
  return parts[0]!;
}
