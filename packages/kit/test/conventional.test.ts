import { describe, expect, it } from 'vitest';
import {
  type Commit,
  cancelReverts,
  changelogEntries,
  isNoise,
  normalizeEntry,
  parseCommit,
} from '../src/conventional.ts';

let n = 0;
const c = (subject: string, body = '', hash?: string): Commit =>
  parseCommit({ hash: hash ?? `${(++n).toString(16).padStart(8, '0')}aaaaaaaa`, subject, body });

describe('parseCommit', () => {
  it('reads type, scope, breaking marks and footers', () => {
    const x = c(
      'feat(router)!: match by phrase',
      'Longer text.\n\nBREAKING CHANGE: the old flag is gone\nRefs: #12\nCloses #34',
    );
    expect(x).toMatchObject({
      type: 'feat',
      scope: 'router',
      breaking: true,
      description: 'match by phrase',
      breakingNote: 'the old flag is gone',
    });
    expect(x.footers.map((f) => f.token)).toEqual(['BREAKING CHANGE', 'Refs', 'Closes']);
    expect(x.refs.sort()).toEqual(['12', '34']);
  });

  it('keeps multi-line footer values and BREAKING-CHANGE', () => {
    const x = c('fix: y', 'BREAKING-CHANGE: one\n  two');
    expect(x.breaking).toBe(true);
    expect(x.breakingNote).toBe('one\ntwo');
  });

  it('leaves non-conventional subjects typeless', () => {
    expect(c('Update README')).toMatchObject({
      type: null,
      scope: null,
      description: 'Update README',
    });
    expect(c('feat:no space').type).toBeNull();
  });

  it('recognizes reverts in both styles', () => {
    expect(c('Revert "feat: add x"', 'This reverts commit abcdef1234567.').reverts).toEqual({
      hash: 'abcdef1234567',
      header: 'feat: add x',
    });
    expect(c('revert: feat: add x').reverts).toEqual({ header: 'feat: add x' });
  });

  it('flags noise', () => {
    for (const s of [
      'Merge pull request #3 from a/b',
      'fixup! feat: x',
      'chore(release): 1.2.0',
      'v1.2.0',
      'WIP stuff',
      'Release 2.0.0',
    ])
      expect(isNoise(c(s))).toBe(true);
    expect(isNoise(c('feat: release notes view'))).toBe(false);
  });
});

describe('cancelReverts', () => {
  it('drops reverted pairs and brings back a reverted revert', () => {
    const a = c('feat: add x', '', '1111111aaaa');
    const r1 = c('Revert "feat: add x"', 'This reverts commit 1111111aaaa.', '2222222bbbb');
    const r2 = c(
      'Revert "Revert "feat: add x""',
      'This reverts commit 2222222bbbb.',
      '3333333cccc',
    );
    // git log order: newest first
    expect(cancelReverts([r1, a])).toEqual([]);
    expect(cancelReverts([r2, r1, a])).toEqual([a]);
    const other = c('fix: other');
    expect(cancelReverts([c('revert: feat: gone'), other])).toHaveLength(2);
  });
});

describe('changelogEntries', () => {
  const commits = [
    c('feat(cli)!: drop the --old flag'),
    c('fix: crash on empty input (#14)'),
    c('feat: remove legacy exporter'),
    c('fix: escape html to stop xss in titles'),
    c('docs: typo'),
    c('Update dependencies'),
    c('feat: add dark mode'),
    c('feat: add dark mode'),
  ];

  it('groups into Keep a Changelog sections', () => {
    const e = changelogEntries(commits, {
      dialect: 'keepachangelog',
      web: 'https://github.com/o/r',
    });
    const by = (s: string) => e.filter((x) => x.section === s).map((x) => x.text);
    expect(by('Added')).toEqual(['Add dark mode']);
    expect(by('Removed')).toEqual([
      '**Breaking:** **cli:** Drop the --old flag',
      'Remove legacy exporter',
    ]);
    expect(by('Fixed')).toEqual(['Crash on empty input ([#14](https://github.com/o/r/issues/14))']);
    expect(by('Security')).toEqual(['Escape html to stop xss in titles']);
    expect(by('Changed')).toEqual(['Update dependencies']);
    expect(e[0]!.breaking).toBe(true);
    expect(e.some((x) => /typo/i.test(x.text))).toBe(false);
  });

  it('uses conventional-changelog titles and can include maintenance', () => {
    const e = changelogEntries(commits, {
      dialect: 'conventional',
      includeMaintenance: true,
      includeOther: false,
    });
    expect(new Set(e.map((x) => x.section))).toEqual(
      new Set(['⚠ BREAKING CHANGES', 'Bug Fixes', 'Features', 'Documentation']),
    );
  });

  it('normalizes entries for duplicate detection', () => {
    expect(normalizeEntry('Add X ([#12](https://x/issues/12)).')).toBe(
      normalizeEntry('add x (#12)'),
    );
  });
});
