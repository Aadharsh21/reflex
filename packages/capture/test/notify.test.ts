import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  markShown,
  pendingSuggestion,
  readSuggestionFile,
  refreshedRecently,
  suggestionLine,
  suggestionPaths,
} from '../src/notify.ts';

function home(items: unknown[] | null) {
  const root = mkdtempSync(join(tmpdir(), 'rfx-notify-'));
  mkdirSync(root, { recursive: true });
  const env = { REFLEX_HOME: root } as NodeJS.ProcessEnv;
  if (items) writeFileSync(suggestionPaths(env).file, JSON.stringify({ updatedAt: 1, items }));
  return env;
}

const item = (id: string, root: string, intent = 'tag and push') => ({
  id,
  root,
  intent,
  count: 2,
});

describe('suggestion hand-off', () => {
  it('reads nothing when no file exists or it is broken', () => {
    const env = home(null);
    expect(readSuggestionFile(env).items).toEqual([]);
    expect(pendingSuggestion('/repo', env)).toBeNull();
    expect(refreshedRecently(60_000, env)).toBe(false);
    writeFileSync(suggestionPaths(env).file, '{not json');
    expect(readSuggestionFile(env).items).toEqual([]);
  });

  it('offers a suggestion for this folder, a subfolder or anywhere, once', () => {
    const env = home([item('s1', '/other'), item('s2', '/repo/'), item('s3', '*')]);
    expect(refreshedRecently(60_000, env)).toBe(true);
    expect(pendingSuggestion('/repo/packages/a', env)?.id).toBe('s2');
    markShown('s2', env);
    expect(pendingSuggestion('/repo', env)?.id).toBe('s3');
    markShown('s3', env);
    expect(pendingSuggestion('/repo', env)).toBeNull();
    expect(pendingSuggestion('/repository', home([item('s4', '/repo')]))).toBeNull();
  });

  it('writes one short line with the accept and dismiss commands', () => {
    expect(suggestionLine(item('s9', '*'))).toBe(
      'Reflex: you\'ve done "tag and push" 2 times. Save it as a script: rfx accept s9 (or rfx dismiss s9)',
    );
    const long = suggestionLine(item('s9', '*', 'x'.repeat(100)));
    expect(long).toContain(`"${'x'.repeat(59)}…"`);
  });

  it('matches a folder reached through a symlink (macOS /var and /private/var)', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'rfx-link-')));
    const real = join(base, 'repo');
    mkdirSync(real);
    const link = join(base, 'repo-link');
    symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(pendingSuggestion(link, home([item('s5', real)]))?.id).toBe('s5');
    expect(pendingSuggestion(join(real, 'sub'), home([item('s6', link)]))?.id).toBe('s6');
  });
});
