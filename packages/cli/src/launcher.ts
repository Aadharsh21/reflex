import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { homePaths } from '@reflex/core/home';
import { claudeDir } from './commands/import.ts';
import { distFile } from './env.ts';

/**
 * `rfx` outside Claude Code (ADR 0034). Claude Code installs each plugin version in its own
 * folder (`.../cache/reflex/reflex/1.0.0/`), so a PATH entry or git hook that names one keeps
 * running an old version after an update, then breaks when the folder is removed. The launcher
 * in `~/.reflex/bin` never moves: it looks up the installed version each time it starts.
 */

const LAUNCHER = `// Written by Reflex: starts the installed version of rfx. Safe to delete.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { rfx, plugins } = JSON.parse(readFileSync(new URL('./launcher.json', import.meta.url), 'utf8'));
let file = rfx;
if (plugins) {
  try {
    const all = JSON.parse(readFileSync(plugins, 'utf8')).plugins ?? {};
    const found = Object.entries(all)
      .filter(([k]) => k.startsWith('reflex@'))
      .flatMap(([, v]) => (Array.isArray(v) ? v : [v]))
      .filter((p) => p?.installPath && existsSync(join(p.installPath, 'dist', 'rfx.mjs')))
      .sort((a, b) =>
        String(b.version).localeCompare(String(a.version), undefined, { numeric: true }),
      );
    if (found[0]) file = join(found[0].installPath, 'dist', 'rfx.mjs');
  } catch {}
}
if (existsSync(file)) await import(pathToFileURL(file).href);
else {
  console.error('Reflex is not installed any more. Install the plugin again: claude plugin install reflex@reflex');
  process.exitCode = 1;
}
`;

export function launcherDir(env: NodeJS.ProcessEnv): string {
  return join(homePaths(env).root, 'bin');
}

export function installedPluginsFile(env: NodeJS.ProcessEnv): string {
  return join(claudeDir(env), 'plugins', 'installed_plugins.json');
}

/** Write (or refresh) the launcher and return the path of its `rfx.mjs`. */
export function writeLauncher(env: NodeJS.ProcessEnv, rfx = distFile('rfx.mjs')): string {
  const dir = launcherDir(env);
  mkdirSync(dir, { recursive: true });
  // A checkout started with `--plugin-dir` stays that checkout; an installed copy is looked up.
  const installed = /[\\/]plugins[\\/]cache[\\/]/.test(rfx);
  writeFileSync(
    join(dir, 'launcher.json'),
    `${JSON.stringify({ rfx, plugins: installed ? installedPluginsFile(env) : null }, null, 2)}\n`,
  );
  const file = join(dir, 'rfx.mjs');
  writeFileSync(file, LAUNCHER);
  writeFileSync(
    join(dir, 'rfx'),
    '#!/bin/sh\nexec node "$(cd "$(dirname "$0")" && pwd)/rfx.mjs" "$@"\n',
  );
  chmodSync(join(dir, 'rfx'), 0o755);
  writeFileSync(join(dir, 'rfx.cmd'), '@echo off\r\nnode "%~dp0rfx.mjs" %*\r\n');
  writeFileSync(
    join(dir, 'rfx.ps1'),
    '& node (Join-Path $PSScriptRoot "rfx.mjs") @args\nexit $LASTEXITCODE\n',
  );
  return file;
}

/**
 * Keep the launcher pointing at the plugin that is running, so git hooks and Claude's shell have
 * one path that survives updates. A launcher someone made for a checkout is left alone.
 */
export function refreshLauncher(env: NodeJS.ProcessEnv, rfx = distFile('rfx.mjs')): void {
  const installed = /[\\/]plugins[\\/](?:cache|synced)[\\/]/;
  if (!installed.test(rfx)) return;
  try {
    const file = join(launcherDir(env), 'launcher.json');
    if (existsSync(file)) {
      const now = JSON.parse(readFileSync(file, 'utf8')) as { rfx?: string };
      if (now.rfx === rfx || (now.rfx && existsSync(now.rfx) && !installed.test(now.rfx))) return;
    }
    writeLauncher(env, rfx);
  } catch {
    // Not worth failing a command over: the next one tries again.
  }
}

const versionIn = (dir: string): string | null => {
  try {
    return String(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version ?? '');
  } catch {
    return null;
  }
};

/** The first `rfx` a terminal would find on PATH, and the version it runs when that is known. */
export function rfxOnPath(env: NodeJS.ProcessEnv): { dir: string; version: string | null } | null {
  const path = env.PATH ?? env.Path ?? '';
  for (const entry of path.split(delimiter)) {
    const dir = entry.replace(/^"|"$/g, '');
    if (!dir || !['rfx', 'rfx.cmd', 'rfx.ps1', 'rfx.exe'].some((f) => existsSync(join(dir, f))))
      continue;
    return { dir: resolve(dir), version: versionIn(dirname(resolve(dir))) };
  }
  return null;
}

/** How to put the launcher first on PATH, for the platform's usual shell. */
export function pathCommand(dir: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? `[Environment]::SetEnvironmentVariable('Path', '${dir.replace(/'/g, "''")};' + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')`
    : `echo 'export PATH="${dir}:$PATH"' >> ~/${platform === 'darwin' ? '.zshrc' : '.bashrc'}`;
}
