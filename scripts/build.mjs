// Bundles the files the plugin ships: the capture hook, the rfx CLI, the runtime SDK and the kit
// of helpers for scripts. Then writes the router cards of the built-in script library.
// The plugin is installed by copying its folder, with no `npm install`, so every bundle must be
// self-contained. The output is committed and CI checks it is up to date (see ADR 0001).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'packages/plugin/dist');
const quiet = process.argv.includes('--quiet');
const version = JSON.parse(readFileSync(join(root, 'packages/cli/package.json'), 'utf8')).version;

// rfx.mjs takes zod from runtime.mjs (which re-exports `z`) instead of bundling a second copy.
const zodFromRuntime = {
  name: 'zod-from-runtime',
  setup(b) {
    b.onResolve({ filter: /^zod$/ }, () => ({ path: './runtime.mjs', external: true }));
  },
};

const entries = [
  { in: 'packages/capture/src/hook.ts', out: 'hook.mjs', plugins: [] },
  { in: 'packages/runtime/src/index.ts', out: 'runtime.mjs', plugins: [] },
  { in: 'packages/kit/src/index.ts', out: 'kit.mjs', plugins: [] },
  { in: 'packages/cli/src/main.ts', out: 'rfx.mjs', plugins: [zodFromRuntime] },
];

mkdirSync(out, { recursive: true });
for (const e of entries) {
  const entry = join(root, e.in);
  if (!existsSync(entry)) continue;
  const result = await build({
    entryPoints: [entry],
    outfile: join(out, e.out),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22.18',
    minify: true,
    keepNames: true,
    plugins: e.plugins,
    legalComments: 'none',
    sourcemap: false,
    metafile: true,
    define: { __REFLEX_VERSION__: JSON.stringify(version) },
    banner: {
      // Bundled CommonJS dependencies may call require(); give them one.
      js: "import { createRequire as __reflexCreateRequire } from 'node:module'; const require = __reflexCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
  if (!quiet) {
    const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0;
    console.log(`  ${e.out.padEnd(12)} ${(bytes / 1024).toFixed(1)} KB`);
  }
}

// Editor types for scripts (ADR 0032).
await import('./build-types.mjs');

// Router cards for the built-in library (loading each script also proves it still imports).
const { execFileSync } = await import('node:child_process');
execFileSync(process.execPath, [join(out, 'rfx.mjs'), 'index', '--builtins', '--quiet'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    REFLEX_NO_BUILTINS: '',
    REFLEX_LIBRARY_DIR: join(root, 'packages/plugin/library'),
  },
});
