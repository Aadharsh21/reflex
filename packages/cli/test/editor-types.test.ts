import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineReflex, z } from '@reflex/runtime';
import { afterAll, describe, expect, it } from 'vitest';
import { chainSource, wireChain } from '../src/chain.ts';
import { ensureEditorTypes, LIBRARY_TSCONFIG, shippedTypesDir } from '../src/editor-types.ts';
import { scriptTemplate } from '../src/library.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
// Inside the repo (git-ignored), so `node:` imports find the repo's @types/node the way they
// find a user's.
const tmp = mkdtempSync(join(ROOT, '.reflex-test-types-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function tsc(dir: string): string {
  try {
    execFileSync(process.execPath, [TSC, '-p', join(dir, 'tsconfig.json')], { encoding: 'utf8' });
    return '';
  } catch (e) {
    return String((e as { stdout?: string }).stdout ?? e);
  }
}

/** A script shaped like the compiler's output: params, named steps, an external step, a hole. */
const COMPILED = `import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'tag-and-push',
  description: 'tag the release and push it',
  params: z.object({
    tag: z.string().describe('the tag to create'),
    notes: z.boolean().default(false),
  }),
  effects: ['read', 'local-write', 'external'],
  async run({ params, sh, step, fs, hole }) {
    const log = await step('Read the log', () => sh\`git log --oneline -5\`);
    await step('Create the tag', () => sh\`git tag \${params.tag}\`);
    if (params.notes) {
      const text = await hole.write('release notes for these commits', { input: log.stdout });
      await fs.write('NOTES.md', text);
    }
    await step.external('Push the tag', () => sh\`git push origin \${params.tag}\`);
  },
});
`;

describe('editor types for scripts', () => {
  it('ships types with a stamp', () => {
    const dir = shippedTypesDir();
    for (const f of [
      'STAMP',
      'runtime/index.d.ts',
      'kit/index.d.ts',
      'zod/index.d.ts',
      'zod/LICENSE',
    ])
      expect(existsSync(join(dir, f)), f).toBe(true);
  });

  it('makes compiled, scaffolded, chained and built-in scripts type-check, and catches mistakes', () => {
    const lib = join(tmp, 'project');
    expect(ensureEditorTypes(lib)).toBe(true);
    expect(readFileSync(join(lib, 'tsconfig.json'), 'utf8')).toBe(LIBRARY_TSCONFIG);
    const put = (name: string, source: string) => {
      mkdirSync(join(lib, 'scripts', name), { recursive: true });
      writeFileSync(join(lib, 'scripts', name, 'script.ts'), source);
    };
    put('tag-and-push', COMPILED);
    put('scaffold', scriptTemplate('scaffold', "it's new"));
    const steps = [
      {
        name: 'bump',
        def: defineReflex({
          name: 'bump',
          description: 'bump',
          params: z.object({ level: z.enum(['patch', 'minor']) }),
          output: z.object({ version: z.string() }),
          run: () => ({ version: '1.0.0' }),
        }),
      },
      {
        name: 'tag',
        def: defineReflex({
          name: 'tag',
          description: 'tag',
          params: z.object({ version: z.string() }),
          run: () => ({}),
        }),
      },
    ];
    put('chained', chainSource('chained', 'bump then tag', steps, wireChain(steps)));
    const builtins = join(ROOT, 'packages', 'plugin', 'library');
    for (const name of readdirSync(builtins))
      if (existsSync(join(builtins, name, 'script.ts')))
        cpSync(join(builtins, name, 'script.ts'), join(lib, 'scripts', name, 'script.ts'));
    expect(tsc(lib)).toBe('');

    put(
      'broken',
      COMPILED.replace('params.tag}`);', 'params.tagg}`);').replace("'tag-and-push'", "'broken'"),
    );
    const out = tsc(lib);
    expect(out).toContain("Property 'tagg' does not exist");
    expect(out).toContain('scripts/broken/script.ts');
  }, 120_000);

  it('refreshes stale types, keeps a tsconfig the user changed, and keeps types out of git', () => {
    const lib = join(tmp, 'refresh');
    ensureEditorTypes(lib);
    writeFileSync(join(lib, 'types', 'STAMP'), 'old\n');
    writeFileSync(join(lib, 'types', 'leftover.d.ts'), '');
    writeFileSync(join(lib, 'tsconfig.json'), '{ "mine": true }\n');
    ensureEditorTypes(lib);
    expect(readFileSync(join(lib, 'types', 'STAMP'), 'utf8')).toBe(
      readFileSync(join(shippedTypesDir(), 'STAMP'), 'utf8'),
    );
    expect(existsSync(join(lib, 'types', 'leftover.d.ts'))).toBe(false);
    expect(readFileSync(join(lib, 'tsconfig.json'), 'utf8')).toBe('{ "mine": true }\n');
    expect(readFileSync(join(lib, 'types', '.gitignore'), 'utf8')).toContain('*');
  });

  it('does nothing, and does not throw, without shipped types', () => {
    const lib = join(tmp, 'none');
    expect(ensureEditorTypes(lib, join(tmp, 'missing'))).toBe(false);
    expect(existsSync(join(lib, 'tsconfig.json'))).toBe(false);
  });
});
