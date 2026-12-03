import { describe, expect, it } from 'vitest';
import {
  addEntries,
  cutRelease,
  newChangelog,
  parseChangelog,
  releaseNotes,
  renderChangelog,
} from '../src/changelog.ts';
import type { Entry } from '../src/conventional.ts';

const KAC = `# Changelog

All notable changes.

## [Unreleased]

### Added

- Hand-written entry
  with a second line

## [1.1.0] - 2026-01-02

### Fixed

- Old fix

[unreleased]: https://github.com/o/r/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/o/r/compare/v1.0.0...v1.1.0
`;

const entry = (section: string, text: string, breaking = false): Entry => ({
  section,
  text,
  breaking,
  hash: 'h',
});

describe('changelog', () => {
  it('round-trips a Keep a Changelog file unchanged', () => {
    expect(renderChangelog(parseChangelog(KAC))).toBe(KAC);
  });

  it('detects dialects', () => {
    expect(parseChangelog(KAC).dialect).toBe('keepachangelog');
    expect(parseChangelog('# C\n\n## 1.0.0 (2026-01-01)\n\n### Features\n\n- x\n').dialect).toBe(
      'conventional',
    );
    expect(parseChangelog('# C\n\n## 0.1.0 (unreleased)\n\n- a\n- b\n').dialect).toBe('flat');
  });

  it('adds new entries above old ones and skips ones already written anywhere', () => {
    const doc = parseChangelog(KAC);
    const added = addEntries(doc, [
      entry('Added', 'New thing'),
      entry('Added', 'hand-written entry with a second line'),
      entry('Fixed', 'Old fix'),
      entry('Fixed', 'New fix'),
    ]);
    expect(added.map((e) => e.text)).toEqual(['New thing', 'New fix']);
    const out = renderChangelog(doc);
    expect(out).toContain(
      '### Added\n\n- New thing\n- Hand-written entry\n  with a second line\n\n### Fixed\n\n- New fix\n\n## [1.1.0]',
    );
  });

  it('cuts a release with compare links and a fresh Unreleased section', () => {
    const doc = parseChangelog(KAC);
    addEntries(doc, [entry('Fixed', 'New fix')]);
    const r = cutRelease(doc, {
      version: '1.2.0',
      date: '2026-12-02',
      tag: 'v1.2.0',
      previousTag: 'v1.1.0',
      web: 'https://github.com/o/r',
    });
    const out = renderChangelog(doc);
    expect(out).toContain('## [Unreleased]\n\n## [1.2.0] - 2026-12-02\n\n### Added');
    expect(out).toContain(
      '[unreleased]: https://github.com/o/r/compare/v1.2.0...HEAD\n[1.2.0]: https://github.com/o/r/compare/v1.1.0...v1.2.0\n[1.1.0]:',
    );
    expect(releaseNotes(r, doc.dialect)).toBe(
      '## Added\n\n- Hand-written entry\n  with a second line\n\n## Fixed\n\n- New fix',
    );
  });

  it('keeps a flat changelog flat and dates its unreleased heading', () => {
    const doc = parseChangelog('# Changelog\n\n## 0.1.0 (unreleased)\n\n- Existing\n');
    addEntries(doc, [entry('Added', 'Something new')]);
    cutRelease(doc, {
      version: '0.1.0',
      date: '2026-12-02',
      tag: 'v0.1.0',
      previousTag: null,
      web: null,
    });
    expect(renderChangelog(doc)).toBe(
      '# Changelog\n\n## 0.1.0 (2026-12-02)\n\n- Something new\n- Existing\n',
    );
  });

  it('follows conventional-changelog headings with links', () => {
    const doc = parseChangelog(
      '# Changelog\n\n## [1.0.0](https://github.com/o/r/compare/v0.9.0...v1.0.0) (2026-01-01)\n\n### Features\n\n- x\n',
    );
    addEntries(doc, [entry('Bug Fixes', 'y')]);
    cutRelease(doc, {
      version: '1.0.1',
      date: '2026-12-02',
      tag: 'v1.0.1',
      previousTag: 'v1.0.0',
      web: 'https://github.com/o/r',
    });
    const out = renderChangelog(doc);
    expect(out).toContain(
      '## [1.0.1](https://github.com/o/r/compare/v1.0.0...v1.0.1) (2026-12-02)\n\n### Bug Fixes\n\n- y',
    );
    expect(out).not.toContain('Unreleased');
  });

  it('starts a new file in Keep a Changelog form', () => {
    const doc = newChangelog();
    addEntries(doc, [entry('Added', 'First')]);
    const out = renderChangelog(doc);
    expect(out).toMatch(/^# Changelog\n\n.*Keep a Changelog/s);
    expect(out).toContain('## [Unreleased]\n\n### Added\n\n- First\n');
  });
});
