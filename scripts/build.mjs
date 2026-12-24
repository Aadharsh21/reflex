// Bundles the files the plugin ships: the capture hook, the rfx CLI, the runtime SDK and the kit
// of helpers for scripts. Then writes the router cards of the built-in script library.
// The plugin is installed by copying its folder, with no `npm install`, so every bundle must be
// self-contained. The output is committed and CI checks it is up to date (see ADR 0001).
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'packages/plugin/dist');
const quiet = process.argv.includes('--quiet');
const version = JSON.parse(readFileSync(join(root, 'packages/cli/package.json'), 'utf8')).version;

/** No file the plugin ships may be larger: the plugin directory cannot scan it (ADR 0042). */
const MAX_BYTES = 256 * 1024;
const require = createRequire(join(root, 'packages/runtime/package.json'));
const zod = dirname(require.resolve('zod/package.json'));

// rfx.mjs takes zod from runtime.mjs (which re-exports `z`) instead of bundling a second copy.
const zodFromRuntime = {
  name: 'zod-from-runtime',
  setup(b) {
    b.onResolve({ filter: /^zod$/ }, () => ({ path: './runtime.mjs', external: true }));
  },
};

// zod's index pulls in its error messages in every language, half of its size. Ship English.
const englishOnly = {
  name: 'zod-english-only',
  setup(b) {
    b.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, () => ({
      contents: "export { default as en } from './en.js';",
      resolveDir: join(zod, 'v4/locales'),
    }));
  },
};

// `parts` are modules that go in files of their own, to keep each file under the limit.
const entries = [
  { in: 'packages/capture/src/hook.ts', out: 'hook' },
  {
    in: 'packages/runtime/src/index.ts',
    out: 'runtime',
    parts: [join(zod, 'v4/core/index.js'), join(zod, 'v4/core/checks.js')],
    plugins: [englishOnly],
  },
  { in: 'packages/kit/src/index.ts', out: 'kit' },
  {
    in: 'packages/cli/src/main.ts',
    out: 'rfx',
    parts: ['packages/compiler/src/index.ts', 'packages/verifier/src/index.ts', 'commander'],
    plugins: [zodFromRuntime],
  },
];

mkdirSync(out, { recursive: true });
for (const f of readdirSync(out)) if (f.endsWith('.mjs')) rmSync(join(out, f));
for (const e of entries) {
  const parts = (e.parts ?? []).map((p) => (p.startsWith('packages/') ? join(root, p) : p));
  const result = await build({
    entryPoints: [
      { in: join(root, e.in), out: e.out },
      ...parts.map((p, i) => ({ in: p, out: `${e.out}-part${i + 1}` })),
    ],
    absWorkingDir: join(root, 'packages/cli'),
    outdir: out,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    splitting: parts.length > 0,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node22.18',
    // Not minified, so anyone (and the directory's security scan) can read what gets installed.
    minify: false,
    plugins: e.plugins ?? [],
    legalComments: 'none',
    sourcemap: false,
    define: { __REFLEX_VERSION__: JSON.stringify(version) },
    banner: {
      // Bundled CommonJS dependencies may call require(); give them one.
      js: "import { createRequire as __reflexCreateRequire } from 'node:module'; const require = __reflexCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
  // The code itself lands in files both sides share; a part's own file only re-exports it and
  // nothing imports it. Shared files are named by hash, so number them: a rebuild then changes
  // files in place.
  const files = result.outputFiles.map((f) => ({ name: basename(f.path), text: f.text }));
  const used = files.filter(
    (f) => f.name === `${e.out}.mjs` || files.some((o) => o.text.includes(`"./${f.name}"`)),
  );
  const names = new Map(
    used
      .filter((f) => f.name.startsWith('chunk-'))
      .map((f, i) => [f.name, `${e.out}-shared${i + 1}.mjs`]),
  );
  for (const f of used) {
    const file = names.get(f.name) ?? f.name;
    const text = f.text.replace(/chunk-[A-Z0-9]+\.mjs/g, (n) => names.get(n) ?? n);
    const bytes = Buffer.byteLength(text);
    if (bytes > MAX_BYTES)
      throw new Error(`${file} is ${bytes} bytes, over the ${MAX_BYTES} limit`);
    writeFileSync(join(out, file), text);
    if (!quiet) console.log(`  ${file.padEnd(20)} ${(bytes / 1024).toFixed(1)} KB`);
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
