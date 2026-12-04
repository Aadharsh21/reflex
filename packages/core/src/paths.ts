import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Forward slashes, no trailing slash, no `./` prefix. */
export function toPosix(p: string): string {
  let s = p.replace(/\\/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s.replace(/^\.\//, '');
}

function isWindowsAbs(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

/** Absolute on POSIX or Windows, whichever OS we run on (recorded paths can come from either). */
export function isAbsoluteAny(p: string): boolean {
  return p.startsWith('/') || isWindowsAbs(p);
}

/**
 * Make a recorded path repo-relative and POSIX when it is inside `root`; otherwise return it
 * absolute with forward slashes. Windows drive letters compare case-insensitively.
 */
export function relativize(p: string, root: string): string {
  const path = toPosix(p);
  if (!isAbsoluteAny(p)) return path === '' ? '.' : path;
  const r = toPosix(root);
  const ci = isWindowsAbs(p) || isWindowsAbs(root);
  const a = ci ? path.toLowerCase() : path;
  const b = ci ? r.toLowerCase() : r;
  if (a === b) return '.';
  if (a.startsWith(`${b}/`)) return path.slice(r.length + 1);
  return path;
}

/** Nearest directory at or above `start` that contains `.git`, or `start` itself. */
export function findRepoRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 64; i++) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

/**
 * Other spellings of the same folder: its real path (through symlinks) and, for macOS, the
 * `/private` form of `/var`, `/tmp` and `/etc` (and back). `cd "/var/folders/..."` reaches the
 * folder that the hooks record as `/private/var/folders/...`.
 */
export function folderAliases(folder: string): string[] {
  const out = new Set([folder]);
  try {
    if (existsSync(folder)) out.add(realpathSync.native(folder));
  } catch {
    // unreadable: keep the spelling given
  }
  for (const f of [...out]) {
    const posix = f.replace(/\\/g, '/');
    if (/^\/private\/(?:var|tmp|etc)(?:\/|$)/.test(posix)) out.add(posix.slice('/private'.length));
    else if (/^\/(?:var|tmp|etc)(?:\/|$)/.test(posix)) out.add(`/private${posix}`);
  }
  return [...out];
}
