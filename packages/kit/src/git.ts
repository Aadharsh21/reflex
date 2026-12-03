/** Parsers for git output and remotes. Pure: scripts run the commands, these read the text. */

export interface Remote {
  host: string;
  /** Owner path (may contain slashes for GitLab subgroups). */
  owner: string;
  repo: string;
  /** Browser URL of the repository, e.g. https://github.com/o/r. */
  web: string;
}

/**
 * Parse a remote URL: https://host/o/r(.git), git@host:o/r(.git), ssh://git@host[:port]/o/r,
 * git://host/o/r. Credentials in the URL are dropped.
 */
export function parseRemote(url: string): Remote | null {
  const u = url.trim();
  let host: string;
  let path: string;
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(u);
  const proto = /^(?:https?|ssh|git|git\+ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(u);
  if (proto) {
    host = proto[1]!;
    path = proto[2]!;
  } else if (scp && !/^[A-Za-z]$/.test(scp[1]!)) {
    host = scp[1]!;
    path = scp[2]!;
  } else return null;
  const parts = path
    .replace(/\.git\/?$/, '')
    .replace(/\/+$/, '')
    .split('/')
    .filter(Boolean);
  if (parts.length < 2) return null;
  const repo = parts.pop()!;
  const owner = parts.join('/');
  // ssh.github.com and other ssh aliases browse on the main host.
  const webHost = host.replace(/^ssh\./, '');
  return { host: webHost, owner, repo, web: `https://${webHost}/${owner}/${repo}` };
}

export function isGitHub(r: Remote | null): boolean {
  return !!r && /(?:^|\.)github\.com$/i.test(r.host);
}

export interface StatusEntry {
  /** Index (staged) status letter, `?` for untracked. */
  index: string;
  /** Work tree status letter. */
  worktree: string;
  path: string;
  /** For renames and copies: the old path. */
  from?: string;
}

/** Parse `git status --porcelain=v1 -z` (paths with spaces and quotes come through raw). */
export function parseStatusZ(text: string): StatusEntry[] {
  const parts = text.split('\0');
  const out: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.length < 4) continue;
    const e: StatusEntry = { index: p[0]!, worktree: p[1]!, path: p.slice(3) };
    if (e.index === 'R' || e.index === 'C') e.from = parts[++i];
    out.push(e);
  }
  return out;
}

export interface LogCommit {
  hash: string;
  subject: string;
  body: string;
  author: string;
  email: string;
  /** Author date, ISO 8601. */
  date: string;
  /** Ref names decorating the commit (`tag: v1.2.0`, `origin/main`). */
  refs: string[];
  files: string[];
}

/** Format for `git log` that `parseLog` reads: fields split by \x1f, commits by \x1e. */
export const LOG_FORMAT = '%x1e%H%x1f%s%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%b%x1f';

/** Parse `git log --format=LOG_FORMAT [--name-only]`. */
export function parseLog(text: string): LogCommit[] {
  const out: LogCommit[] = [];
  for (const chunk of text.split('\x1e')) {
    if (!chunk.trim()) continue;
    const f = chunk.split('\x1f');
    if (f.length < 8) continue;
    const files = (f[7] ?? '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    out.push({
      hash: f[0]!.trim(),
      subject: f[1] ?? '',
      author: f[2] ?? '',
      email: f[3] ?? '',
      date: f[4] ?? '',
      refs: (f[5] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      body: (f[6] ?? '').trim(),
      files,
    });
  }
  return out;
}

/** Tag naming the repository already uses: `v1.2.3`, `1.2.3`, `name@1.2.3`, `name-v1.2.3`. */
export interface TagStyle {
  prefix: string;
}

export function tagStyle(tags: string[]): TagStyle {
  const counts = new Map<string, number>();
  for (const t of tags) {
    const m = /^(.*?)(\d+\.\d+\.\d+(?:[-+][\w.]+)?)$/.exec(t.trim());
    if (m) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return { prefix: best ? best[0] : 'v' };
}

/** The version in a tag of that style, or null. */
export function versionFromTag(tag: string, style: TagStyle): string | null {
  if (!tag.startsWith(style.prefix)) return null;
  const v = tag.slice(style.prefix.length);
  return /^\d+\.\d+\.\d+(?:[-+][\w.]+)?$/.test(v) ? v : null;
}

/**
 * Contents from `git cat-file --batch` output, one entry per requested object, in order
 * (null when missing). Sizes are bytes, so this walks the UTF-8 bytes, not the characters.
 */
export function parseCatFileBatch(stdout: string): (string | null)[] {
  const buf = Buffer.from(stdout, 'utf8');
  const out: (string | null)[] = [];
  let i = 0;
  while (i < buf.length) {
    const nl = buf.indexOf(10, i);
    if (nl === -1) break;
    const header = buf.subarray(i, nl).toString('utf8');
    i = nl + 1;
    const m = /^\S+ \S+ (\d+)$/.exec(header);
    if (!m) {
      // "<name> missing", "<name> ambiguous" and the like.
      if (header.trim()) out.push(null);
      continue;
    }
    const size = Number(m[1]);
    out.push(buf.subarray(i, i + size).toString('utf8'));
    i += size + 1;
  }
  return out;
}
