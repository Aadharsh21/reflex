/**
 * Read and update a CHANGELOG.md without rewriting what people wrote by hand. The file's own
 * dialect (Keep a Changelog, conventional-changelog, or flat bullets) and heading style are
 * detected and reused; new entries are merged into the unreleased section, skipping ones that
 * say the same thing as an existing entry.
 */

import { type Dialect, type Entry, normalizeEntry, SECTION_ORDER } from './conventional.ts';

export interface Release {
  heading: string;
  /** Version in the heading, if any (`0.1.0` in `## 0.1.0 (unreleased)`). */
  version: string | null;
  unreleased: boolean;
  /** Lines between the heading and the first group or bullet (kept as written). */
  intro: string[];
  /** `### Title` → bullet items (each item may span several lines). Untitled bullets use ''. */
  groups: Map<string, string[]>;
  /** Lines after the content we understand (kept as written). */
  outro: string[];
}

export interface ChangelogDoc {
  preamble: string[];
  releases: Release[];
  /** Link reference definitions at the end: `[1.2.0]: https://...`. */
  links: string[];
  dialect: Dialect;
}

const RELEASE_HEADING = /^##\s+(?!#)/;
const VERSION_IN = /\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?/;
const LINK_DEF = /^\[[^\]]+\]:\s*\S+/;

function detectDialect(releases: Release[]): Dialect {
  const titles = releases.flatMap((r) => [...r.groups.keys()]).filter(Boolean);
  if (titles.length === 0) {
    const anyBullets = releases.some((r) => (r.groups.get('')?.length ?? 0) > 0);
    return anyBullets ? 'flat' : 'keepachangelog';
  }
  const keep = new Set(SECTION_ORDER.keepachangelog);
  const keepHits = titles.filter((t) => keep.has(t)).length;
  return keepHits >= titles.length / 2 ? 'keepachangelog' : 'conventional';
}

export function parseChangelog(text: string): ChangelogDoc {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const links: string[] = [];
  while (
    lines.length &&
    (LINK_DEF.test(lines[lines.length - 1]!) || lines[lines.length - 1] === '')
  ) {
    const l = lines.pop()!;
    if (l) links.unshift(l);
  }
  const preamble: string[] = [];
  const releases: Release[] = [];
  let cur: Release | null = null;
  let group: string | null = null;
  let item: string[] | null = null;
  const flush = () => {
    if (cur && item && group !== null) cur.groups.get(group)!.push(item.join('\n'));
    item = null;
  };
  for (const line of lines) {
    if (RELEASE_HEADING.test(line)) {
      flush();
      const version = VERSION_IN.exec(line)?.[1] ?? null;
      cur = {
        heading: line,
        version,
        unreleased: /unreleased/i.test(line),
        intro: [],
        groups: new Map(),
        outro: [],
      };
      releases.push(cur);
      group = null;
      continue;
    }
    if (!cur) {
      preamble.push(line);
      continue;
    }
    const h3 = /^###\s+(.+?)\s*$/.exec(line);
    if (h3) {
      flush();
      group = h3[1]!;
      if (!cur.groups.has(group)) cur.groups.set(group, []);
      continue;
    }
    const bullet = /^[-*+]\s+/.test(line);
    if (bullet) {
      flush();
      if (group === null) {
        group = '';
        if (!cur.groups.has('')) cur.groups.set('', []);
      }
      item = [line.replace(/^[*+]\s+/, '- ')];
      continue;
    }
    if (item && /^\s+\S/.test(line)) {
      item.push(line);
      continue;
    }
    flush();
    if (line.trim() === '') continue;
    if (cur.groups.size === 0) cur.intro.push(line);
    else cur.outro.push(line);
  }
  flush();
  return { preamble, releases, links, dialect: detectDialect(releases) };
}

function renderRelease(r: Release, dialect: Dialect): string[] {
  const out = [r.heading, ''];
  if (r.intro.length) out.push(...r.intro, '');
  const known = SECTION_ORDER[dialect];
  const titles = [...r.groups.keys()].filter((t) => (r.groups.get(t)?.length ?? 0) > 0);
  titles.sort((a, b) => {
    const ia = known.indexOf(a);
    const ib = known.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
  for (const t of titles) {
    if (t) out.push(`### ${t}`, '');
    out.push(...r.groups.get(t)!, '');
  }
  if (r.outro.length) out.push(...r.outro, '');
  return out;
}

export function renderChangelog(doc: ChangelogDoc): string {
  const out: string[] = [];
  const pre = [...doc.preamble];
  while (pre.length && pre[pre.length - 1] === '') pre.pop();
  if (pre.length) out.push(...pre, '');
  for (const r of doc.releases) out.push(...renderRelease(r, doc.dialect));
  while (out.length && out[out.length - 1] === '') out.pop();
  if (doc.links.length) out.push('', ...doc.links);
  return `${out.join('\n')}\n`;
}

/** A new changelog in Keep a Changelog form. */
export function newChangelog(): ChangelogDoc {
  return {
    preamble: [
      '# Changelog',
      '',
      'Notable changes to this project, newest first. The format follows',
      '[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow',
      '[Semantic Versioning](https://semver.org/spec/v2.0.0.html).',
    ],
    releases: [],
    links: [],
    dialect: 'keepachangelog',
  };
}

function unreleasedHeading(doc: ChangelogDoc): string {
  return doc.dialect === 'keepachangelog' ? '## [Unreleased]' : '## Unreleased';
}

/** The unreleased section, created at the top if missing. */
export function unreleased(doc: ChangelogDoc): Release {
  let r = doc.releases.find((x) => x.unreleased);
  if (!r) {
    r = {
      heading: unreleasedHeading(doc),
      version: null,
      unreleased: true,
      intro: [],
      groups: new Map(),
      outro: [],
    };
    doc.releases.unshift(r);
  }
  return r;
}

/** Every entry already written anywhere in the file, normalized, so nothing is listed twice. */
function writtenEntries(doc: ChangelogDoc): Set<string> {
  const s = new Set<string>();
  for (const r of doc.releases)
    for (const items of r.groups.values())
      for (const item of items) s.add(normalizeEntry(item.replace(/^-\s+/, '')));
  return s;
}

/** Add entries to the unreleased section. Returns the ones that were new. */
export function addEntries(doc: ChangelogDoc, entries: Entry[]): Entry[] {
  const r = unreleased(doc);
  const written = writtenEntries(doc);
  const added: Entry[] = [];
  // Entries arrive newest first; changelogs list newest first too, above older unreleased ones.
  const fresh = entries.filter((e) => !written.has(normalizeEntry(e.text)));
  const bySection = new Map<string, string[]>();
  for (const e of fresh) {
    const section = doc.dialect === 'flat' ? '' : e.section;
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section)!.push(`- ${e.text}`);
    written.add(normalizeEntry(e.text));
    added.push(e);
  }
  for (const [section, items] of bySection) {
    const existing = r.groups.get(section) ?? [];
    r.groups.set(section, [...items, ...existing]);
  }
  return added;
}

/** True when the unreleased section has no entries. */
export function isEmptyRelease(r: Release): boolean {
  return [...r.groups.values()].every((items) => items.length === 0);
}

export interface ReleaseInfo {
  version: string;
  date: string;
  /** Tag of this release and of the previous one, for compare links. */
  tag: string;
  previousTag: string | null;
  web: string | null;
}

function compareUrl(web: string, from: string | null, to: string): string {
  if (!from) return /gitlab/i.test(web) ? `${web}/-/tags/${to}` : `${web}/releases/tag/${to}`;
  return /gitlab/i.test(web)
    ? `${web}/-/compare/${from}...${to}`
    : `${web}/compare/${from}...${to}`;
}

/** The heading of a release, in the style the file already uses for its releases. */
export function releaseHeading(
  doc: ChangelogDoc,
  info: ReleaseInfo,
  unreleasedText?: string,
): string {
  const sample = doc.releases.find((r) => !r.unreleased && r.version);
  const url = info.web ? compareUrl(info.web, info.previousTag, info.tag) : null;
  if (sample) {
    let h = sample.heading.replace(sample.version!, info.version);
    h = h.replace(/\d{4}-\d{2}-\d{2}/, info.date);
    // A linked heading gets the new compare link, or loses a stale one when there is no remote.
    h = h.replace(/\]\((https?:\/\/[^)]+)\)/, url ? `](${url})` : ']');
    return h;
  }
  // A heading like "## 0.1.0 (unreleased)": the same shape with the date.
  if (unreleasedText && /\d+\.\d+\.\d+/.test(unreleasedText)) {
    return unreleasedText
      .replace(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/, info.version)
      .replace(/unreleased/i, info.date);
  }
  if (doc.dialect === 'conventional')
    return url
      ? `## [${info.version}](${url}) (${info.date})`
      : `## ${info.version} (${info.date})`;
  return `## [${info.version}] - ${info.date}`;
}

/**
 * Turn the unreleased section into a release: it gets the version heading, and (in Keep a
 * Changelog files) a fresh empty `[Unreleased]` heading goes above it. Link definitions are
 * updated when the file has them or the heading uses `[x.y.z]` references.
 */
export function cutRelease(doc: ChangelogDoc, info: ReleaseInfo): Release {
  const r = unreleased(doc);
  const old = r.heading;
  r.heading = releaseHeading(doc, info, old);
  r.unreleased = false;
  r.version = info.version;
  if (doc.dialect === 'keepachangelog') {
    const i = doc.releases.indexOf(r);
    doc.releases.splice(i, 0, {
      heading: /^##\s+\[/.test(old) ? old : '## [Unreleased]',
      version: null,
      unreleased: true,
      intro: [],
      groups: new Map(),
      outro: [],
    });
  }
  const usesRefs = doc.links.length > 0 || /^##\s+\[[^\]]+\](?!\()/.test(r.heading);
  if (info.web && usesRefs) {
    const key = (l: string) => /^\[([^\]]+)\]:/.exec(l)?.[1]?.toLowerCase();
    const others = doc.links.filter(
      (l) => !['unreleased', info.version.toLowerCase()].includes(key(l) ?? ''),
    );
    const unrel = doc.links.find((l) => key(l) === 'unreleased');
    const fresh: string[] = [];
    if (unrel || doc.dialect === 'keepachangelog')
      fresh.push(
        `[${unrel ? /^\[([^\]]+)\]/.exec(unrel)![1] : 'Unreleased'}]: ${compareUrl(info.web, info.tag, 'HEAD')}`,
      );
    fresh.push(`[${info.version}]: ${compareUrl(info.web, info.previousTag, info.tag)}`);
    doc.links = [...fresh, ...others];
  }
  return r;
}

/** The body of one release (its groups and bullets), for release notes. */
export function releaseNotes(r: Release, dialect: Dialect): string {
  const lines = renderRelease(r, dialect).slice(2);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n').replace(/^### /gm, '## ');
}
