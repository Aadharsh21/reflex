import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { sha256 } from '@reflex/core/hash';
import { removeDir } from '@reflex/core/remove-dir';

/**
 * A disposable copy of a repository for verification.
 *
 * With git and a known start commit: `git clone --shared` (objects are borrowed, nothing is
 * copied) checked out at that commit. Unlike `git worktree`, a clone has its own refs, so a
 * script that tags or branches during verification cannot touch the real repository. Remotes
 * keep their names but point nowhere. Otherwise: a plain copy of the working tree that skips
 * ignored files. `node_modules` is linked, not copied, so tests and builds still run (ADR 0009).
 */
export interface Sandbox {
  dir: string;
  kind: 'clone' | 'copy';
  cleanup: () => void;
}

const MAX_FILES = 20_000;
const MAX_BYTES = 200 * 1024 * 1024;
const DISABLED_REMOTE = 'reflex-sandbox-disabled:/no-network';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }).trim();
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

function linkNodeModules(root: string, dir: string): void {
  const src = join(root, 'node_modules');
  const dest = join(dir, 'node_modules');
  if (existsSync(src) && !existsSync(dest)) {
    // Junctions need no admin rights on Windows; elsewhere this is a normal directory symlink.
    symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
  }
}

function listFiles(root: string): string[] {
  const viaGit = tryGit(root, ['ls-files', '-co', '--exclude-standard', '-z']);
  if (viaGit !== null) return viaGit.split('\0').filter(Boolean);
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(relative(root, p).split(sep).join('/'));
      if (out.length > MAX_FILES)
        throw new Error(`Too many files to copy for verification (over ${MAX_FILES}).`);
    }
  };
  walk(root);
  return out;
}

/** Refs an episode created; a clone made after the episode already has them, so remove them. */
export interface CreatedRefs {
  tags: string[];
  branches: string[];
}

export function createSandbox(
  root: string,
  head: string | null,
  created: CreatedRefs = { tags: [], branches: [] },
): Sandbox {
  const base = mkdtempSync(join(tmpdir(), 'reflex-verify-'));
  const dir = join(base, 'repo');
  // A leftover folder in the temp directory must not fail a verification that has its answer.
  const cleanup = () => {
    removeDir(base, 3_000);
  };
  try {
    const isRepo = tryGit(root, ['rev-parse', '--is-inside-work-tree']) === 'true';
    const commit =
      isRepo && head
        ? tryGit(root, ['rev-parse', '--verify', '--quiet', `${head}^{commit}`])
        : null;
    if (commit) {
      git(base, ['clone', '--quiet', '--shared', '--no-checkout', root, dir]);
      // Line endings as in the developer's working tree: a clone otherwise takes the machine's
      // settings (core.autocrlf=true on Git for Windows), and recorded edits stop matching.
      for (const key of ['core.autocrlf', 'core.eol', 'core.safecrlf']) {
        const v = tryGit(root, ['config', '--get', key]);
        if (v) git(dir, ['config', key, v]);
      }
      git(dir, ['checkout', '--quiet', '--detach', commit]);
      for (const remote of (tryGit(dir, ['remote']) ?? '').split('\n').filter(Boolean))
        git(dir, ['remote', 'remove', remote]);
      for (const remote of (tryGit(root, ['remote']) ?? '').split('\n').filter(Boolean))
        git(dir, ['remote', 'add', remote, DISABLED_REMOTE]);
      for (const key of ['user.name', 'user.email']) {
        const v = tryGit(root, ['config', '--get', key]);
        if (v) git(dir, ['config', key, v]);
      }
      for (const t of created.tags) tryGit(dir, ['tag', '-d', t]);
      // Tags on commits made after the run started did not exist yet (a later run's release).
      const list = (args: string[]) => (tryGit(dir, args) ?? '').split('\n').filter(Boolean);
      const atStart = new Set(list(['tag', '--points-at', commit]));
      for (const t of list(['tag', '--contains', commit]))
        if (!atStart.has(t)) tryGit(dir, ['tag', '-d', t]);
      for (const b of created.branches) tryGit(dir, ['branch', '-D', b]);
      git(dir, ['config', 'commit.gpgsign', 'false']);
      git(dir, ['config', 'tag.gpgsign', 'false']);
      linkNodeModules(root, dir);
      return { dir, kind: 'clone', cleanup };
    }
    let bytes = 0;
    for (const f of listFiles(root)) {
      const src = join(root, f);
      if (!existsSync(src) || !lstatSync(src).isFile()) continue;
      bytes += lstatSync(src).size;
      if (bytes > MAX_BYTES)
        throw new Error('The repository is too large to copy for verification (over 200 MB).');
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      copyFileSync(src, join(dir, f));
    }
    mkdirSync(dir, { recursive: true });
    linkNodeModules(root, dir);
    return { dir, kind: 'copy', cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * Content hash of every file, ignoring `.git` and `node_modules`. Where git itself stores CRLF text
 * as LF (`core.autocrlf`, on by default in Git for Windows), so does the hash: there `sed -i` leaves
 * LF and an edit keeps CRLF, and git sees no difference. Everywhere else every byte counts.
 */
export function treeDigest(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const autocrlf = existsSync(join(dir, '.git'))
    ? tryGit(dir, ['config', '--get', 'core.autocrlf'])
    : null;
  const gitDropsCr = autocrlf === 'true' || autocrlf === 'input';
  const content = (p: string) => {
    const raw = readFileSync(p);
    // Like git, leave binary files alone: a NUL byte, or a CR that does not end a line.
    if (!gitDropsCr || !raw.includes('\r\n') || raw.includes(0)) return raw;
    const text = raw.toString('latin1');
    return /\r(?!\n)/.test(text) ? raw : Buffer.from(text.replaceAll('\r\n', '\n'), 'latin1');
  };
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(relative(dir, p).split(sep).join('/'), sha256(content(p)));
    }
  };
  walk(dir);
  return out;
}

/**
 * What git holds after a run, independent of commit hashes and dates: each commit made since
 * `since` as its tree and subject, and every branch and tag as the tree it points to.
 */
export function gitDigest(dir: string, since: string | null): string[] {
  if (tryGit(dir, ['rev-parse', '--is-inside-work-tree']) !== 'true') return [];
  const commits = since
    ? (tryGit(dir, ['log', '--format=commit %T %s', `${since}..HEAD`]) ?? '')
    : '';
  const refs = tryGit(dir, ['for-each-ref', '--format=%(refname) %(*tree)%(tree)']) ?? '';
  return [...commits.split('\n'), ...refs.split('\n')].filter(Boolean);
}

/** Files that differ between two digests. */
export function diffDigests(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [k, v] of a) if (b.get(k) !== v) out.push(b.has(k) ? `${k} differs` : `${k} missing`);
  for (const k of b.keys()) if (!a.has(k)) out.push(`${k} unexpected`);
  return out.sort();
}
