import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPluginEnabled, checkTerminal } from '../src/commands/doctor.ts';
import {
  installedPluginsFile,
  launcherDir,
  refreshLauncher,
  writeLauncher,
} from '../src/launcher.ts';

let tmp: ReturnType<typeof tempDir>;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  tmp = tempDir();
  env = { REFLEX_HOME: join(tmp.dir, 'reflex'), CLAUDE_CONFIG_DIR: join(tmp.dir, 'claude') };
});
afterEach(() => tmp.cleanup());

/** An installed plugin version whose `rfx` prints its version and arguments. */
function install(version: string): string {
  const dir = join(tmp.dir, 'claude', 'plugins', 'cache', 'reflex', 'reflex', version);
  for (const d of ['dist', 'bin']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, 'bin', 'rfx'), '');
  writeFileSync(
    join(dir, 'dist', 'rfx.mjs'),
    `console.log('${version}', ...process.argv.slice(2));`,
  );
  return dir;
}
const record = (...versions: string[]) =>
  writeFileSync(
    installedPluginsFile(env),
    JSON.stringify({
      version: 2,
      plugins: {
        'reflex@reflex': versions.map((v) => ({ version: v, installPath: install(v) })),
        'other@x': [{ version: '9.0.0', installPath: tmp.dir }],
      },
    }),
  );
const start = (file: string) => spawnSync(process.execPath, [file, 'list'], { encoding: 'utf8' });

describe('the rfx launcher', () => {
  it('starts the installed version, also after a plugin update', () => {
    const old = install('1.9.0');
    record('1.9.0');
    const file = writeLauncher(env, join(old, 'dist', 'rfx.mjs'));
    expect(start(file).stdout.trim()).toBe('1.9.0 list');
    record('1.9.0', '1.10.0');
    expect(start(file).stdout.trim()).toBe('1.10.0 list');
  });

  it('keeps using a checkout, and explains a removed plugin', () => {
    const checkout = join(tmp.dir, 'checkout.mjs');
    writeFileSync(checkout, "console.log('checkout');");
    record('1.9.0');
    expect(start(writeLauncher(env, checkout)).stdout.trim()).toBe('checkout');
    const gone = start(writeLauncher(env, join(tmp.dir, 'gone.mjs')));
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain('claude plugin install reflex@reflex');
  });

  it('is written by the plugin itself, and follows a copy synced from claude.ai', () => {
    const file = join(launcherDir(env), 'rfx.mjs');
    const synced = (version: string) => {
      const dir = join(tmp.dir, 'claude', 'plugins', 'synced', version, 'dist');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'rfx.mjs'), `console.log('${version}');`);
      return join(dir, 'rfx.mjs');
    };
    refreshLauncher(env, join(tmp.dir, 'checkout', 'dist', 'rfx.mjs'));
    expect(existsSync(file)).toBe(false);
    refreshLauncher(env, synced('1.1.0'));
    expect(start(file).stdout.trim()).toBe('1.1.0');
    refreshLauncher(env, synced('1.2.0'));
    expect(start(file).stdout.trim()).toBe('1.2.0');
  });

  it('leaves a launcher made for a checkout alone', () => {
    const checkout = join(tmp.dir, 'checkout.mjs');
    writeFileSync(checkout, "console.log('checkout');");
    const file = writeLauncher(env, checkout);
    refreshLauncher(env, join(install('1.9.0'), 'dist', 'rfx.mjs'));
    expect(start(file).stdout.trim()).toBe('checkout');
  });

  it('doctor knows a plugin synced from claude.ai is on', () => {
    const none = join(tmp.dir, 'none.json');
    expect(checkPluginEnabled(none, '/h/.claude/plugins/synced/x/reflex/dist/rfx.mjs').status).toBe(
      'pass',
    );
    expect(checkPluginEnabled(none, '/h/checkout/dist/rfx.mjs').status).toBe('warn');
  });

  it('doctor warns when PATH finds another version first', () => {
    const old = join(install('0.1.0'), 'bin');
    const own = join(install('1.0.1'), 'bin');
    const check = (...dirs: string[]) =>
      checkTerminal({ ...env, PATH: dirs.join(delimiter) }, '1.0.1');
    expect(check(old, own)).toMatchObject({
      status: 'warn',
      detail: expect.stringContaining('0.1.0'),
      fix: expect.stringContaining(old),
    });
    expect(check(own, old).status).toBe('pass');
    expect(check(tmp.dir)).toMatchObject({
      status: 'pass',
      detail: expect.stringContaining('not on PATH'),
    });
    writeLauncher(env);
    expect(check(launcherDir(env), old)).toMatchObject({
      status: 'pass',
      detail: expect.stringContaining('follows plugin updates'),
    });
  });
});
