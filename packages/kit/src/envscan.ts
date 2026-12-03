/**
 * Environment variables: the names a `.env`-style file defines (values are never kept) and
 * the names code reads, across common languages and config formats.
 */

/** Names defined in a dotenv file. Values are skipped as they are read and never returned. */
export function envFileKeys(text: string): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  let inMultiline: string | null = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (inMultiline) {
      if (line.includes(inMultiline)) inMultiline = null;
      continue;
    }
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const value = m[2]!.trim();
    // A quoted value that opens on this line and closes later spans several lines.
    const q = /^(["'`])/.exec(value)?.[1];
    if (q && (value.length === 1 || !value.slice(1).includes(q))) inMultiline = q;
    if (!seen.has(m[1]!)) {
      seen.add(m[1]!);
      keys.push(m[1]!);
    }
  }
  return keys;
}

const NAME = '([A-Z_][A-Z0-9_]*)';
const USAGE: RegExp[] = [
  // JavaScript / TypeScript
  new RegExp(`process\\.env\\.${NAME}`, 'g'),
  new RegExp(`process\\.env\\[\\s*['"\`]${NAME}['"\`]\\s*\\]`, 'g'),
  new RegExp(`import\\.meta\\.env\\.${NAME}`, 'g'),
  new RegExp(`Deno\\.env\\.get\\(\\s*['"\`]${NAME}['"\`]`, 'g'),
  new RegExp(`Bun\\.env\\.${NAME}`, 'g'),
  // Python
  new RegExp(`os\\.environ\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`os\\.environ\\.get\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`os\\.getenv\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`env\\(\\s*['"]${NAME}['"]`, 'g'), // django-environ, Laravel
  // Go, Rust, Java, C#, Ruby, PHP, Elixir
  new RegExp(`os\\.(?:Getenv|LookupEnv)\\(\\s*"${NAME}"`, 'g'),
  new RegExp(`env::var(?:_os)?\\(\\s*"${NAME}"`, 'g'),
  new RegExp(`env!\\(\\s*"${NAME}"`, 'g'),
  new RegExp(`System\\.getenv\\(\\s*"${NAME}"`, 'g'),
  new RegExp(`Environment\\.GetEnvironmentVariable\\(\\s*"${NAME}"`, 'g'),
  new RegExp(`ENV\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`ENV\\.fetch\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`getenv\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\$_(?:ENV|SERVER)\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`System\\.get_env\\(\\s*"${NAME}"`, 'g'),
];
// Compose files, Dockerfiles, shell and CI config: ${NAME} and ${NAME:-default}.
const INTERPOLATION = new RegExp(`\\$\\{${NAME}(?::?[-?=+][^}]*)?\\}`, 'g');

const CODE_EXT =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rs|java|kt|kts|scala|cs|rb|php|ex|exs|swift|dart)$/;
const CONFIG_FILE = /(?:^|\/)(?:docker-compose[\w.-]*\.ya?ml|compose[\w.-]*\.ya?ml)$/;

/** True for files worth scanning for variable names. */
export function scanTarget(path: string): boolean {
  return CODE_EXT.test(path) || CONFIG_FILE.test(path);
}

/** Variables read by one file's text. */
export function envUsages(path: string, text: string): Set<string> {
  const out = new Set<string>();
  if (CODE_EXT.test(path))
    for (const re of USAGE) for (const m of text.matchAll(re)) out.add(m[1]!);
  if (CONFIG_FILE.test(path)) for (const m of text.matchAll(INTERPOLATION)) out.add(m[1]!);
  return out;
}

/** Variables every platform provides; never reported as missing from the example file. */
export const PROVIDED = new Set([
  'NODE_ENV',
  'PATH',
  'HOME',
  'USER',
  'PWD',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'CI',
  'PORT',
  'HOSTNAME',
  'LANG',
  'TERM',
  'TZ',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'GITHUB_ACTIONS',
  'GITHUB_TOKEN',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'NETLIFY',
  'DEV',
  'PROD',
  'MODE',
  'SSR',
  'BASE_URL',
  'DEBUG',
]);

/** Example files, most common name first. */
export const EXAMPLE_FILES = [
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  '.env.defaults',
  'example.env',
  '.env.local.example',
];
export const ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local'];
