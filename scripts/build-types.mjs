// Builds the editor types the plugin ships in packages/plugin/types: declarations for
// `@aadharsh21/reflex/runtime` and `@aadharsh21/reflex/kit`, plus zod's own declarations
// (MIT, licence copied alongside). `rfx` copies this folder next to a script library and
// writes a tsconfig.json that maps the imports to it, so scripts type-check in an editor
// with nothing installed (ADR 0032).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'packages/plugin/types');
const tmp = join(root, 'packages/plugin/.types-tmp');

rmSync(tmp, { recursive: true, force: true });
execFileSync(
  process.execPath,
  [
    join(root, 'node_modules/typescript/bin/tsc'),
    '-p',
    join(root, 'scripts/tsconfig.types.json'),
    '--outDir',
    tmp,
  ],
  { stdio: 'inherit' },
);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** Imports of `./x.ts` become `./x.js`, which every resolver maps to `./x.d.ts`. */
function rewrite(text) {
  return text
    .replace(/(from\s+'\.{1,2}\/[^']+)\.ts'/g, "$1.js'")
    .replace(/'@reflex\/core\/effects'/g, "'./effects.js'");
}

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

for (const pkg of ['runtime', 'kit']) {
  const src = join(tmp, pkg, 'src');
  for (const file of walk(src)) {
    if (!file.endsWith('.d.ts')) continue;
    const dest = join(out, pkg, relative(src, file));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, rewrite(readFileSync(file, 'utf8')));
  }
}
rmSync(tmp, { recursive: true, force: true });

// The one type the runtime takes from @reflex/core, which is not shipped.
const effects = readFileSync(join(root, 'packages/core/src/effects.ts'), 'utf8');
const effectClass = /^export type EffectClass = [^;]+;/m.exec(effects);
if (!effectClass) throw new Error('EffectClass not found in packages/core/src/effects.ts');
writeFileSync(join(out, 'runtime/effects.d.ts'), `${effectClass[0]}\n`);

// zod's declarations: the root entry and v4 (classic, core, English messages), which is all
// runtime.mjs carries.
const require = createRequire(join(root, 'packages/runtime/package.json'));
const zod = dirname(require.resolve('zod/package.json'));
const zodOut = join(out, 'zod');
mkdirSync(zodOut, { recursive: true });
copyFileSync(join(zod, 'index.d.ts'), join(zodOut, 'index.d.ts'));
copyFileSync(join(zod, 'LICENSE'), join(zodOut, 'LICENSE'));
cpSync(join(zod, 'v4'), join(zodOut, 'v4'), {
  recursive: true,
  filter: (p) =>
    !p.includes(`${join(zod, 'v4', 'mini')}`) &&
    (dirname(p) !== join(zod, 'v4', 'locales') || p.endsWith('en.d.ts')) &&
    (!/\.\w+$/.test(p) || p.endsWith('.d.ts')),
});
writeFileSync(join(zodOut, 'v4/locales/index.d.ts'), 'export { default as en } from "./en.js";\n');
const zodVersion = JSON.parse(readFileSync(join(zod, 'package.json'), 'utf8')).version;
writeFileSync(join(zodOut, 'VERSION'), `${zodVersion}\n`);

// A stamp of the contents, so `rfx` refreshes a library's copy only when the types changed.
const hash = createHash('sha256');
for (const file of [...walk(out)].sort()) {
  hash.update(relative(out, file).split('\\').join('/'));
  hash.update(readFileSync(file));
}
writeFileSync(join(out, 'STAMP'), `${hash.digest('hex').slice(0, 16)}\n`);
