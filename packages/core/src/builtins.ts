import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reflexHome } from './home.ts';
import { findRepoRoot } from './paths.ts';

/**
 * Where the built-in script library lives: next to the bundles in an installed plugin
 * (`dist/../library`), or in the plugin package when running from sources.
 * `REFLEX_NO_BUILTINS=1` turns the library off (tests use it); `REFLEX_LIBRARY_DIR` moves it.
 */
export function builtinRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.REFLEX_NO_BUILTINS === '1') return null;
  if (env.REFLEX_LIBRARY_DIR)
    return existsSync(env.REFLEX_LIBRARY_DIR) ? env.REFLEX_LIBRARY_DIR : null;
  for (const rel of ['../library', '../../plugin/library']) {
    const p = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(p)) return p;
  }
  return null;
}

export interface BuiltinSettings {
  /** Every built-in script is off. */
  off: boolean;
  /** These built-in scripts are off. */
  disabled: string[];
}

function settingsFile(env: NodeJS.ProcessEnv): string {
  return join(reflexHome(env), 'builtins.json');
}

export function builtinSettings(env: NodeJS.ProcessEnv = process.env): BuiltinSettings {
  try {
    const s = JSON.parse(readFileSync(settingsFile(env), 'utf8')) as Partial<BuiltinSettings>;
    return {
      off: s.off === true,
      disabled: Array.isArray(s.disabled) ? s.disabled.filter((x) => typeof x === 'string') : [],
    };
  } catch {
    return { off: false, disabled: [] };
  }
}

export function writeBuiltinSettings(
  s: BuiltinSettings,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const file = settingsFile(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ off: s.off, disabled: [...new Set(s.disabled)].sort() }, null, 2)}\n`,
  );
}

export function builtinEnabled(name: string, s: BuiltinSettings): boolean {
  return !s.off && !s.disabled.includes(name);
}

const pathCache = new Map<string, boolean>();

/** Is a program on PATH? (PATHEXT on Windows.) Cached per process. */
export function onPath(bin: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const key = `${bin}\0${env.PATH ?? env.Path ?? ''}`;
  const hit = pathCache.get(key);
  if (hit !== undefined) return hit;
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').map((e) => e.toLowerCase())]
      : [''];
  let found = false;
  outer: for (const d of dirs) {
    for (const e of exts) {
      try {
        if (statSync(join(d, bin + e)).isFile()) {
          found = true;
          break outer;
        }
      } catch {}
    }
  }
  pathCache.set(key, found);
  return found;
}

/**
 * Check a script's `requires` list: `git` (inside a repository), `file:<path>` (relative to the
 * repository root, or the folder outside one), `bin:<name>` (on PATH); `a|b` means either.
 * Returns the requirements that are not met.
 */
export function unmetRequirements(
  requires: readonly string[] | undefined,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (!requires?.length) return [];
  const root = findRepoRoot(cwd);
  const one = (r: string): boolean => {
    const [kind, ...rest] = r.split(':');
    const arg = rest.join(':');
    if (kind === 'git') return existsSync(join(root, '.git'));
    if (kind === 'file') {
      if (!arg.includes('*')) return existsSync(join(root, arg)) || existsSync(join(cwd, arg));
      // A simple pattern like *.sln, matched against the names in the root folder.
      const re = new RegExp(
        `^${arg.replace(/[.+^${}()[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`,
        'i',
      );
      try {
        return readdirSync(root).some((n) => re.test(n));
      } catch {
        return false;
      }
    }
    if (kind === 'bin') return onPath(arg, env);
    return true; // unknown requirement kinds never block
  };
  return requires.filter((r) => !r.split('|').some((alt) => one(alt.trim())));
}

/** "a git repository", "package.json", "the gh command": for messages. */
export function describeRequirement(r: string): string {
  return r
    .split('|')
    .map((alt) => {
      const [kind, ...rest] = alt.trim().split(':');
      const arg = rest.join(':');
      if (kind === 'git') return 'a git repository';
      if (kind === 'file') return arg;
      if (kind === 'bin') return `the ${arg} command`;
      return alt;
    })
    .join(' or ');
}
