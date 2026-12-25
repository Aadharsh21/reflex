// Schema checks for the plugin and marketplace manifests, for CI machines without Claude Code.
// Where the `claude` CLI exists, `claude plugin validate packages/plugin` is the stronger check.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = join(root, 'packages/plugin');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const errors = [];
const check = (cond, msg) => {
  if (!cond) errors.push(msg);
};

const manifest = read(join(plugin, '.claude-plugin/plugin.json'));
const cliVersion = read(join(root, 'packages/cli/package.json')).version;
check(manifest.name === 'reflex', 'plugin name must be "reflex"');
check(!/^claude-/.test(manifest.name), 'plugin names starting with claude- are reserved');
check(manifest.author?.name === 'Aadharsh Arunn', 'plugin author must be Aadharsh Arunn');
check(
  manifest.version === cliVersion,
  `plugin version ${manifest.version} != cli version ${cliVersion}`,
);

const hooks = read(join(plugin, 'hooks/hooks.json'));
const known = [
  'SessionStart',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
  'SessionEnd',
];
for (const [event, groups] of Object.entries(hooks.hooks ?? {})) {
  check(known.includes(event), `unexpected hook event ${event}`);
  for (const g of groups) {
    for (const h of g.hooks) {
      check(h.type === 'command', `${event}: hook type must be command`);
      check(
        h.command === 'node' && Array.isArray(h.args),
        `${event}: use exec form (command "node" plus args)`,
      );
      const file = String(h.args?.[0] ?? '').replace(`$${'{'}CLAUDE_PLUGIN_ROOT}`, plugin);
      check(existsSync(file), `${event}: ${file} does not exist (run pnpm bundle)`);
    }
  }
}
for (const f of ['dist/rfx.mjs', 'dist/runtime.mjs', 'dist/hook.mjs']) {
  check(existsSync(join(plugin, f)), `missing ${f}`);
}

// What Anthropic's plugin directory checks that `claude plugin validate` does not (ADR 0042).
const files = readdirSync(plugin, { recursive: true, withFileTypes: true })
  .map((e) => ({ e, path: join(e.parentPath, e.name) }))
  .filter(({ e, path }) => e.isFile() && !path.includes('node_modules'))
  .map(({ path }) => path);
check(files.length <= 512, `the plugin has ${files.length} files, over 512`);
for (const f of files) {
  if (/\.(png|jpg|woff2)$/.test(f)) continue;
  check(statSync(f).size < 256 * 1024, `${f} is 256 KiB or larger`);
}
check(!existsSync(join(plugin, 'bin')), 'claude.ai refuses to install a plugin with a bin/ folder');
const readme = join(plugin, 'README.md');
const prose = existsSync(readme) ? readFileSync(readme, 'utf8').replace(/```[\s\S]*?```/g, '') : '';
check(prose.split(/\s+/).length >= 40, 'packages/plugin/README.md needs at least 40 words');
check(existsSync(join(plugin, '.claude-plugin/icon.png')), 'missing .claude-plugin/icon.png');

const market = read(join(root, '.claude-plugin/marketplace.json'));
check(market.owner?.name === 'Aadharsh Arunn', 'marketplace owner must be Aadharsh Arunn');
const entry = market.plugins?.find((p) => p.name === 'reflex');
check(
  entry && existsSync(join(root, entry.source)),
  'marketplace must list reflex with a valid source',
);

if (errors.length) {
  console.error(errors.map((e) => `x ${e}`).join('\n'));
  process.exit(1);
}
console.log('plugin and marketplace manifests look valid');
