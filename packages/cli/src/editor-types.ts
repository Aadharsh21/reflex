import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { distFile } from './env.ts';

/** The editor types shipped with the plugin (`packages/plugin/types`, built by scripts/build-types.mjs). */
export function shippedTypesDir(): string {
  return join(dirname(distFile('runtime.mjs')), '..', 'types');
}

/**
 * The tsconfig.json written next to a script library. Scripts import `@aadharsh21/reflex/*`,
 * which is not installed in the user's repo; the paths point editors at the copied types.
 * `types` is left unset so a repo's own `@types/node` is picked up for `node:` imports.
 */
export const LIBRARY_TSCONFIG = `// Written by Reflex so the scripts in this folder type-check in your editor.
// Reflex does not overwrite this file; delete it to get the current version back.
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023"],
    "module": "Preserve",
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "noEmit": true,
    "strict": true,
    "skipLibCheck": true,
    "paths": {
      "@aadharsh21/reflex": ["./types/runtime/index.d.ts"],
      "@aadharsh21/reflex/runtime": ["./types/runtime/index.d.ts"],
      "@aadharsh21/reflex/kit": ["./types/kit/index.d.ts"],
      "zod": ["./types/zod/index.d.ts"]
    }
  },
  "include": ["**/*.ts"],
  "exclude": ["**/versions/**", "**/drafts/**"]
}
`;

function stamp(dir: string): string | null {
  try {
    return readFileSync(join(dir, 'STAMP'), 'utf8').trim();
  } catch {
    return null;
  }
}

/**
 * Put editor types next to a script library (`<root>/types`) and a tsconfig.json that maps the
 * script imports to them (`<root>/tsconfig.json`, only if missing). The types are refreshed
 * when the shipped copy changes, and kept out of git by their own `.gitignore`. Never throws:
 * a script still runs without its editor types.
 */
export function ensureEditorTypes(root: string, source = shippedTypesDir()): boolean {
  try {
    if (!existsSync(join(source, 'STAMP'))) return false;
    const dest = join(root, 'types');
    if (stamp(dest) !== stamp(source)) {
      rmSync(dest, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });
      cpSync(source, dest, { recursive: true });
      writeFileSync(
        join(dest, '.gitignore'),
        '# Copied by Reflex from its plugin; refreshed on demand.\n*\n',
      );
    }
    const tsconfig = join(root, 'tsconfig.json');
    if (!existsSync(tsconfig)) writeFileSync(tsconfig, LIBRARY_TSCONFIG);
    return true;
  } catch {
    return false;
  }
}
