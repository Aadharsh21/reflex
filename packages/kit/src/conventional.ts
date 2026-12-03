/**
 * Conventional Commits 1.0.0: parse commit messages, cancel reverted pairs, and group the rest
 * into changelog sections in the dialect a project already uses.
 */

export interface RawCommit {
  hash: string;
  subject: string;
  body?: string;
  date?: string;
  author?: string;
}

export interface Commit extends RawCommit {
  /** `feat`, `fix`, ... (lowercase); null for a message that does not follow the convention. */
  type: string | null;
  scope: string | null;
  breaking: boolean;
  /** What the breaking change note says (the footer, or the description for `!`). */
  breakingNote: string | null;
  description: string;
  footers: { token: string; value: string }[];
  /** Issue and pull request numbers mentioned (`#12`, `Closes #12`). */
  refs: string[];
  /** For a revert: the hash and/or header of the commit it undoes. */
  reverts: { hash?: string; header?: string } | null;
}

const HEADER = /^([A-Za-z][\w-]*)(?:\(([^()\r\n]*)\))?(!)?:[ \t]+(.+)$/;
const FOOTER = /^(BREAKING[ -]CHANGE|[A-Za-z][\w-]*)(?::[ \t]+| #)(.*)$/;

export function parseCommit(raw: RawCommit): Commit {
  const subject = raw.subject.trim();
  const body = (raw.body ?? '').replace(/\r\n/g, '\n').trim();
  const out: Commit = {
    ...raw,
    subject,
    type: null,
    scope: null,
    breaking: false,
    breakingNote: null,
    description: subject,
    footers: [],
    refs: [],
    reverts: null,
  };
  const m = HEADER.exec(subject);
  if (m) {
    out.type = m[1]!.toLowerCase();
    out.scope = m[2]?.trim() || null;
    out.breaking = m[3] === '!';
    out.description = m[4]!.trim();
    if (out.breaking) out.breakingNote = out.description;
  }

  // Footers: the trailing block of `Token: value` lines (values may continue on later lines).
  const paragraphs = body.split(/\n{2,}/);
  const last = paragraphs.length > 0 ? paragraphs[paragraphs.length - 1]! : '';
  const lines = last.split('\n');
  if (lines.length > 0 && FOOTER.test(lines[0]!)) {
    for (const line of lines) {
      const f = FOOTER.exec(line);
      if (f) out.footers.push({ token: f[1]!, value: f[2]!.trim() });
      else if (out.footers.length > 0) {
        const prev = out.footers[out.footers.length - 1]!;
        prev.value = `${prev.value}\n${line.trim()}`.trim();
      }
    }
  }
  for (const f of out.footers) {
    if (/^BREAKING[ -]CHANGE$/.test(f.token)) {
      out.breaking = true;
      out.breakingNote = f.value || out.breakingNote;
    }
  }

  const refs = new Set<string>();
  for (const r of `${subject}\n${body}`.matchAll(/(?:^|[\s(,])(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/g))
    refs.add(r[1]!);
  out.refs = [...refs];

  // Reverts: `revert: <header>` or git's own `Revert "<header>"` with "This reverts commit <sha>".
  const sha = /This reverts commit ([0-9a-f]{7,40})/i.exec(body)?.[1];
  const gitRevert = /^Revert "(.+)"$/.exec(subject);
  if (out.type === 'revert' || gitRevert) {
    out.type = 'revert';
    out.reverts = {};
    if (sha) out.reverts.hash = sha.toLowerCase();
    const header = gitRevert ? gitRevert[1]! : out.description.replace(/^"(.+)"$/, '$1');
    if (header) out.reverts.header = header;
  }
  return out;
}

/** Commits that are housekeeping no reader of a changelog wants to see. */
export function isNoise(c: Commit): boolean {
  const s = c.subject;
  return (
    /^Merge (?:pull request|branch|remote-tracking branch|tag)\b/.test(s) ||
    /^(?:fixup|squash|amend)! /.test(s) ||
    /^wip\b/i.test(s) ||
    isReleaseCommit(c)
  );
}

/** "chore(release): 1.2.0", "release: v1.2.0", "v1.2.0", "Bump version to 1.2.0", "1.2.0". */
export function isReleaseCommit(c: {
  subject: string;
  type?: string | null;
  scope?: string | null;
}): boolean {
  const s = c.subject.trim();
  if (c.type === 'release' || (c.type === 'chore' && c.scope === 'release')) return true;
  return (
    /^v?\d+\.\d+\.\d+(?:[-+][\w.]+)?$/.test(s) ||
    /^(?:release|bump version|version bump|prepare release)\b.*\d+\.\d+\.\d+/i.test(s)
  );
}

/**
 * Drop each revert together with the commit it undoes, when both are in the list. Newest
 * reverts go first, so reverting a revert brings the original change back.
 * `commits` is in git log order (newest first); the result keeps that order.
 */
export function cancelReverts(commits: Commit[]): Commit[] {
  const gone = new Set<Commit>();
  for (const r of commits) {
    if (gone.has(r) || !r.reverts) continue;
    const target = commits.find(
      (c) =>
        c !== r &&
        !gone.has(c) &&
        ((r.reverts!.hash && c.hash.toLowerCase().startsWith(r.reverts!.hash)) ||
          (!r.reverts!.hash && r.reverts!.header === c.subject)),
    );
    if (target) {
      gone.add(r);
      gone.add(target);
    }
  }
  return commits.filter((c) => !gone.has(c));
}

/** How a changelog groups its entries. */
export type Dialect = 'keepachangelog' | 'conventional' | 'flat';

export const SECTION_ORDER: Record<Dialect, string[]> = {
  keepachangelog: ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'],
  conventional: [
    '⚠ BREAKING CHANGES',
    'Features',
    'Bug Fixes',
    'Performance Improvements',
    'Reverts',
    'Documentation',
    'Code Refactoring',
    'Tests',
    'Build System',
    'Continuous Integration',
    'Miscellaneous Chores',
    'Styles',
    'Other Changes',
  ],
  flat: [''],
};

const MAINTENANCE = new Set(['docs', 'style', 'refactor', 'test', 'tests', 'build', 'ci', 'chore']);

const CONVENTIONAL_TITLES: Record<string, string> = {
  feat: 'Features',
  fix: 'Bug Fixes',
  perf: 'Performance Improvements',
  revert: 'Reverts',
  docs: 'Documentation',
  refactor: 'Code Refactoring',
  test: 'Tests',
  tests: 'Tests',
  build: 'Build System',
  ci: 'Continuous Integration',
  chore: 'Miscellaneous Chores',
  style: 'Styles',
};

/** Keep a Changelog section for a commit, from its type and the words it starts with. */
function keepSection(c: Commit): string {
  const d = c.description.toLowerCase();
  if (/\b(?:security|vulnerab|cve-\d|xss|csrf|injection)\b/.test(d)) return 'Security';
  if (/^(?:deprecate)/.test(d)) return 'Deprecated';
  if (/^(?:remove|drop|delete)\b/.test(d)) return 'Removed';
  if (c.type === 'fix') return 'Fixed';
  if (c.type === 'feat') return 'Added';
  return 'Changed';
}

export interface Entry {
  section: string;
  text: string;
  breaking: boolean;
  hash: string;
}

export interface GroupOptions {
  dialect: Dialect;
  /** Also list docs, tests, refactors, CI and chores (hidden by default). */
  includeMaintenance?: boolean;
  /** List commits that do not follow the convention (default true: a project that does not use
   * Conventional Commits would otherwise get an empty changelog). */
  includeOther?: boolean;
  /** Web URL of the repository, for linking `#12` references. */
  web?: string | null;
}

function sentence(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function linkRefs(text: string, web: string | null | undefined): string {
  if (!web) return text;
  const issues = /gitlab/i.test(web) ? `${web}/-/issues` : `${web}/issues`;
  return text.replace(
    /(^|[\s(])#(\d+)\b/g,
    (_, pre: string, n: string) => `${pre}[#${n}](${issues}/${n})`,
  );
}

/** Turn commits (newest first) into changelog entries, after removing noise and reverted pairs. */
export function changelogEntries(commits: Commit[], opts: GroupOptions): Entry[] {
  const includeOther = opts.includeOther ?? true;
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const c of cancelReverts(commits.filter((c) => !isNoise(c)))) {
    if (c.type === null && !includeOther) continue;
    if (c.type && MAINTENANCE.has(c.type) && !opts.includeMaintenance && !c.breaking) continue;
    if (c.type && !MAINTENANCE.has(c.type) && !CONVENTIONAL_TITLES[c.type] && !c.breaking) {
      // An unknown type (`wip:`, `release:`) is not user-facing unless it breaks something.
      if (!opts.includeMaintenance) continue;
    }
    let section: string;
    if (opts.dialect === 'flat') section = '';
    else if (opts.dialect === 'keepachangelog') section = keepSection(c);
    else if (c.breaking) section = '⚠ BREAKING CHANGES';
    else section = c.type ? (CONVENTIONAL_TITLES[c.type] ?? 'Other Changes') : 'Other Changes';

    const text = c.breaking && c.breakingNote ? c.breakingNote : c.description;
    let line = sentence(text);
    if (c.scope) line = `**${c.scope}:** ${line}`;
    if (c.breaking && opts.dialect !== 'conventional') line = `**Breaking:** ${line}`;
    line = linkRefs(line, opts.web);
    const key = normalizeEntry(line);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ section, text: line, breaking: c.breaking, hash: c.hash });
  }
  // Breaking changes first within each section, otherwise newest first (git order).
  return out.sort((a, b) => Number(b.breaking) - Number(a.breaking));
}

/** Text used to tell whether two entries say the same thing (case, links, refs, punctuation). */
export function normalizeEntry(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[(#\d+)\]\([^)]*\)/g, '$1')
    .replace(/\(?#\d+\)?/g, '')
    .replace(/[`*_.,:;!?()[\]"']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
