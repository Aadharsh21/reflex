import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homePaths } from '@reflex/core/home';
import { findRepoRoot } from '@reflex/core/paths';

export type Scope = 'project' | 'global';

export interface ScriptEntry {
  name: string;
  scope: Scope;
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

function scan(root: string, scope: Scope): ScriptEntry[] {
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

/** All scripts; a project script hides a global one with the same name. */
export function listScripts(cwd: string, env: NodeJS.ProcessEnv): ScriptEntry[] {
  const roots = libraryRoots(cwd, env);
  const project = scan(roots.project, 'project');
  const names = new Set(project.map((s) => s.name));
  const global = scan(roots.global, 'global').filter((s) => !names.has(s.name));
  return [...project, ...global].sort((a, b) => a.name.localeCompare(b.name));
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
function ensurePackageJson(dir: string): void {
  const pkg = join(dir, 'package.json');
  if (!existsSync(pkg)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(pkg, `${JSON.stringify({ private: true, type: 'module' }, null, 2)}\n`);
  }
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
  ensurePackageJson(join(root, '..'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, scriptTemplate(name, description));
  return { name, scope, dir, file, description };
}

export function removeScript(entry: ScriptEntry): void {
  rmSync(entry.dir, { recursive: true, force: true });
}
