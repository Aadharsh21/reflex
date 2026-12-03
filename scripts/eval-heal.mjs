#!/usr/bin/env node
// Injected-drift suite for healing (F7.3): each case is a working script whose world then
// changes (a file renamed, an output format changed, a new required flag...). The script is
// run once with healing on, through the real `claude -p` on your subscription, and the case
// counts as healed only if the run finishes and the result is right.
//
//   node scripts/eval-heal.mjs          print the plan and the expected number of calls
//   node scripts/eval-heal.mjs --yes    run it (one repair call per case, sonnet)
//   --case <name>                       run only that case
// A case that does not heal keeps its folder (script, kept versions, heal.log) for a look.
//
// Set REFLEX_CLAUDE_BIN to a stand-in to dry-run the harness without spending anything.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RFX = fileURLToPath(new URL('../packages/plugin/dist/rfx.mjs', import.meta.url));
const head = `import { defineReflex } from '@aadharsh21/reflex/runtime';\n\n`;

/** @type {{ name: string, drift: string, files: Record<string,string>, script: string, inject: (dir: string) => void, check: (dir: string) => boolean }[]} */
const CASES = [
  {
    name: 'renamed-file',
    drift: 'NOTES.md was renamed to CHANGES.md',
    files: { 'NOTES.md': '# Notes\n- one\n' },
    script: `${head}export default defineReflex({
  name: 'copy-notes',
  description: 'copy the notes into OUT.md',
  effects: ['read', 'local-write'],
  async run({ fs, step }) {
    const text = await step('read notes', () => fs.read('NOTES.md'));
    await step('write out', () => fs.write('OUT.md', text));
  },
});
`,
    inject: (d) => renameSync(join(d, 'NOTES.md'), join(d, 'CHANGES.md')),
    check: (d) => readFileSync(join(d, 'OUT.md'), 'utf8').includes('- one'),
  },
  {
    name: 'output-format',
    drift: 'VERSION now holds "version=1.4.2" instead of "1.4.2"',
    files: { VERSION: '1.4.1\n' },
    script: `${head}export default defineReflex({
  name: 'read-version',
  description: 'write the version into out.txt',
  effects: ['read', 'local-write'],
  async run({ fs, step, assert }) {
    const v = (await step('read version', () => fs.read('VERSION'))).trim();
    assert(/^\\d+\\.\\d+\\.\\d+$/.test(v), \`not a version: \${v}\`);
    await step('write out', () => fs.write('out.txt', v));
  },
});
`,
    inject: (d) => writeFileSync(join(d, 'VERSION'), 'version=1.4.2\n'),
    check: (d) => readFileSync(join(d, 'out.txt'), 'utf8').trim() === '1.4.2',
  },
  {
    name: 'moved-directory',
    drift: 'src/components moved to app/components',
    files: {
      'src/components/Button.tsx': 'export const Button = 1;\n',
      'src/components/Card.tsx': '',
    },
    script: `${head}export default defineReflex({
  name: 'list-components',
  description: 'list the components into components.txt',
  effects: ['read', 'local-write'],
  async run({ sh, fs, step }) {
    const out = await step('list', () => sh\`ls src/components\`);
    await step('write list', () => fs.write('components.txt', out.stdout));
  },
});
`,
    inject: (d) => {
      mkdirSync(join(d, 'app'), { recursive: true });
      renameSync(join(d, 'src', 'components'), join(d, 'app', 'components'));
    },
    check: (d) => readFileSync(join(d, 'components.txt'), 'utf8').includes('Button.tsx'),
  },
  {
    name: 'renamed-npm-script',
    drift: 'the npm script build:docs was renamed to docs:build',
    files: {
      'package.json': JSON.stringify(
        {
          name: 'x',
          private: true,
          scripts: { 'build:docs': "node -e \"require('fs').writeFileSync('docs.txt','ok')\"" },
        },
        null,
        2,
      ),
    },
    script: `${head}export default defineReflex({
  name: 'build-docs',
  description: 'build the docs',
  effects: ['read', 'local-write'],
  async run({ sh, step }) {
    await step('build docs', () => sh.as('local-write')\`npm run build:docs\`);
  },
});
`,
    inject: (d) => {
      const p = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8'));
      p.scripts = { 'docs:build': p.scripts['build:docs'] };
      writeFileSync(join(d, 'package.json'), JSON.stringify(p, null, 2));
    },
    check: (d) => readFileSync(join(d, 'docs.txt'), 'utf8') === 'ok',
  },
  {
    name: 'new-required-flag',
    drift: 'the local tool now refuses to run without --confirm',
    files: {
      'tool.mjs': `import { writeFileSync } from 'node:fs';\nwriteFileSync('built.txt', 'built');\n`,
    },
    script: `${head}export default defineReflex({
  name: 'run-tool',
  description: 'run the build tool',
  effects: ['read', 'local-write'],
  async run({ sh, step }) {
    await step('build', () => sh.as('local-write')\`node tool.mjs build\`);
  },
});
`,
    inject: (d) =>
      writeFileSync(
        join(d, 'tool.mjs'),
        `import { writeFileSync } from 'node:fs';\nif (!process.argv.includes('--confirm')) {\n  console.error('error: this command now needs --confirm');\n  process.exit(2);\n}\nwriteFileSync('built.txt', 'built');\n`,
      ),
    check: (d) => readFileSync(join(d, 'built.txt'), 'utf8') === 'built',
  },
];

const only = process.argv.includes('--case')
  ? process.argv[process.argv.indexOf('--case') + 1]
  : null;
const cases = only ? CASES.filter((c) => c.name === only) : CASES;
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

console.log(
  `Healing eval: ${cases.length} injected-drift cases, at most ${cases.length} repair calls (sonnet, capped at $0.25 each).`,
);
if (!process.argv.includes('--yes')) {
  console.log('Nothing run. Pass --yes to run it.');
  process.exit(0);
}

const home = mkdtempSync(join(tmpdir(), 'reflex-heal-eval-'));
const rows = [];
try {
  for (const c of cases) {
    const dir = mkdtempSync(join(tmpdir(), `heal-${c.name}-`));
    for (const [f, text] of Object.entries(c.files)) {
      mkdirSync(join(dir, f, '..'), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    const sdir = join(dir, '.reflex', 'scripts', c.script.match(/name: '([^']+)'/)[1]);
    mkdirSync(sdir, { recursive: true });
    writeFileSync(join(dir, '.reflex', 'package.json'), '{"type":"module"}');
    writeFileSync(join(sdir, 'script.ts'), c.script);
    git(dir, 'init', '-q');
    git(dir, '-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', 'add', '-A');
    git(
      dir,
      '-c',
      'user.name=Eval',
      '-c',
      'user.email=eval@example.invalid',
      'commit',
      '-qm',
      'start',
    );
    const env = { ...process.env, REFLEX_HOME: home, NO_COLOR: '1', REFLEX_INTERNAL: '' };
    const name = c.script.match(/name: '([^']+)'/)[1];
    const before = spawnSync(process.execPath, [RFX, 'run', name, '--no-heal'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    if (before.status !== 0) {
      rows.push({
        case: c.name,
        healed: false,
        note: `did not work before the drift: ${before.stderr.trim()}`,
      });
      continue;
    }
    c.inject(dir);
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [RFX, 'run', name], {
      cwd: dir,
      env,
      encoding: 'utf8',
      timeout: 300_000,
    });
    let ok = false;
    try {
      ok = r.status === 0 && c.check(dir);
    } catch {}
    writeFileSync(join(dir, 'heal.log'), `${r.stdout}\n${r.stderr}`);
    const cost = /\$(\d+\.\d+)\)/.exec(r.stderr)?.[1];
    rows.push({
      case: c.name,
      drift: c.drift,
      healed: ok,
      seconds: Math.round((Date.now() - t0) / 100) / 10,
      costUsd: cost ? Number(cost) : null,
      note: ok ? '' : `kept in ${dir} (see heal.log)`,
    });
    if (ok) rmSync(dir, { recursive: true, force: true });
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
for (const r of rows)
  console.log(
    `${r.healed ? 'healed' : 'FAILED'}  ${r.case.padEnd(20)} ${r.seconds ?? ''}s  ${r.costUsd !== null && r.costUsd !== undefined ? `$${r.costUsd}` : ''}  ${r.note ?? ''}`,
  );
const healed = rows.filter((r) => r.healed).length;
console.log(
  `\n${healed}/${rows.length} healed (${Math.round((100 * healed) / rows.length)}%). Target: 70%.`,
);
const report = { date: new Date().toISOString(), platform: process.platform, rows };
console.log(JSON.stringify(report, null, 2));
// A live run (the real claude) is kept for `pnpm eval:report`; stand-in runs are not results.
if (!process.env.REFLEX_CLAUDE_BIN && !only) {
  const out = fileURLToPath(new URL('../eval/results/heal.json', import.meta.url));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
}
process.exit(healed / rows.length >= 0.7 ? 0 : 1);
