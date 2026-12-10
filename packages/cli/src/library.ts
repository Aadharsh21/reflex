import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtinEnabled, builtinRoot, builtinSettings } from '@reflex/core/builtins';
import { homePaths } from '@reflex/core/home';
import { findRepoRoot } from '@reflex/core/paths';
import { ensureEditorTypes } from './editor-types.ts';

/** Where scripts are written. */
export type Scope = 'project' | 'global';
/** Where a script was found: also the read-only built-in library shipped with Reflex. */
export type EntryScope = Scope | 'builtin';

export interface ScriptEntry {
  name: string;
  scope: EntryScope;
  dir: string;
  file: string;
  description: string;
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

export function isValidName(name: string): boolean {
  return NAME.test(name) && name.length <= 64;
}

export function libraryRoots(cwd: string, env: NodeJS.ProcessEnv): Record<Scope, string> {
  return {
    project: join(findRepoRoot(cwd), '.reflex', 'scripts'),
    global: homePaths(env).globalScripts,
  };
}

/** Pull the description out of the source without executing the script. */
export function readDescription(source: string): string {
  const m = /description:\s*(['"`])((?:\\.|(?!\1).)*)\1/s.exec(source);
  return m ? m[2]!.replace(/\\(.)/g, '$1') : '';
}

function scan(root: string, scope: EntryScope): ScriptEntry[] {
  if (!existsSync(root)) return [];
  const out: ScriptEntry[] = [];
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    const file = ['script.ts', 'script.mts', 'script.mjs', 'script.js']
      .map((f) => join(dir, f))
      .find((f) => existsSync(f));
    if (!file || !isValidName(name)) continue;
    out.push({ name, scope, dir, file, description: readDescription(readFileSync(file, 'utf8')) });
  }
  return out;
}

/**
 * All scripts; a project script hides a global one with the same name, and both hide a
 * built-in one. Built-in scripts that were turned off are left out unless `all` is set.
 */
export function listScripts(
  cwd: string,
  env: NodeJS.ProcessEnv,
  opts: { all?: boolean } = {},
): ScriptEntry[] {
  const roots = libraryRoots(cwd, env);
  const project = scan(roots.project, 'project');
  const names = new Set(project.map((s) => s.name));
  const global = scan(roots.global, 'global').filter((s) => !names.has(s.name));
  for (const g of global) names.add(g.name);
  const root = builtinRoot(env);
  const settings = builtinSettings(env);
  const builtin = root
    ? scan(root, 'builtin').filter(
        (s) => !names.has(s.name) && (opts.all || builtinEnabled(s.name, settings)),
      )
    : [];
  return [...project, ...global, ...builtin].sort((a, b) => a.name.localeCompare(b.name));
}

/** Built-in scripts shipped with Reflex, whether on or off. */
export function listBuiltins(env: NodeJS.ProcessEnv): ScriptEntry[] {
  const root = builtinRoot(env);
  return root ? scan(root, 'builtin').sort((a, b) => a.name.localeCompare(b.name)) : [];
}

/** Narrow an entry to one the user owns (built-in scripts are read-only). */
export function isUserEntry(e: ScriptEntry): e is ScriptEntry & { scope: Scope } {
  return e.scope !== 'builtin';
}

export function findScript(name: string, cwd: string, env: NodeJS.ProcessEnv): ScriptEntry | null {
  return listScripts(cwd, env).find((s) => s.name === name) ?? null;
}

export function scriptTemplate(name: string, description: string): string {
  return `import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: '${name}',
  description: '${description.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, ' ')}',
  params: z.object({}),
  effects: ['read', 'local-write'],

  async run({ sh, step, log }) {
    const status = await step('check status', () => sh\`git status --short\`);
    log(status.stdout.trim() || 'Working tree is clean');
  },
});
`;
}

/** Marks the folder as ESM so Node runs \`script.ts\` files as modules on every OS. */
/**
 * The folder above a library's scripts (`.reflex/` in a repo) gets a package.json that makes
 * the scripts ES modules, and editor types with a tsconfig.json so they type-check.
 */
export function ensureLibraryFiles(dir: string): void {
  const pkg = join(dir, 'package.json');
  if (!existsSync(pkg)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(pkg, `${JSON.stringify({ private: true, type: 'module' }, null, 2)}\n`);
  }
  ensureEditorTypes(dir);
}

export function createScript(
  name: string,
  scope: Scope,
  description: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): ScriptEntry {
  const root = libraryRoots(cwd, env)[scope];
  const dir = join(root, name);
  const file = join(dir, 'script.ts');
  if (existsSync(dir))
    throw new Error(`A ${scope} script named "${name}" already exists at ${dir}`);
  ensureLibraryFiles(join(root, '..'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, scriptTemplate(name, description));
  return { name, scope, dir, file, description };
}

/**
 * Copy a built-in script into the user's library so it can be changed (tweaks, repairs, edits).
 * The copy hides the built-in one from then on.
 */
export function ejectScript(
  entry: ScriptEntry,
  scope: Scope,
  cwd: string,
  env: NodeJS.ProcessEnv,
): ScriptEntry {
  if (entry.scope !== 'builtin')
    throw new Error(`${entry.name} is already your own (${entry.scope}) script`);
  const root = libraryRoots(cwd, env)[scope];
  const dir = join(root, entry.name);
  if (existsSync(dir))
    throw new Error(`A ${scope} script named "${entry.name}" already exists at ${dir}`);
  ensureLibraryFiles(join(root, '..'));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'script.ts');
  writeFileSync(file, readFileSync(entry.file));
  return { name: entry.name, scope, dir, file, description: entry.description };
}

export function removeScript(entry: ScriptEntry): void {
  rmSync(entry.dir, { recursive: true, force: true });
}
