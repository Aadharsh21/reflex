import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureRepo } from '../../runtime/test/fixture.ts';
import {
  cronError,
  cronMatches,
  installGitHook,
  parseEvent,
  removeGitHook,
} from '../src/triggers.ts';

describe('cron', () => {
  const at = (s: string) => new Date(s);
  it('matches minutes, ranges, steps and lists', () => {
    expect(cronMatches('* * * * *', at('2026-12-07T09:00:00'))).toBe(true);
    expect(cronMatches('0 9 * * 1', at('2026-12-07T09:00:00'))).toBe(true); // a Monday
    expect(cronMatches('0 9 * * 1', at('2026-12-08T09:00:00'))).toBe(false);
    expect(cronMatches('*/15 9-17 * * 1-5', at('2026-12-08T13:45:00'))).toBe(true);
    expect(cronMatches('*/15 9-17 * * 1-5', at('2026-12-08T13:44:00'))).toBe(false);
    expect(cronMatches('0 0 * * 7', at('2026-12-06T00:00:00'))).toBe(true); // 7 is Sunday too
    expect(cronMatches('30 8 1,15 * *', at('2026-12-15T08:30:00'))).toBe(true);
    // Both day fields restricted: either may match (standard cron).
    expect(cronMatches('0 0 1 * 1', at('2026-12-07T00:00:00'))).toBe(true);
  });
  it('explains bad expressions', () => {
    expect(cronError('* * *')).toContain('five fields');
    expect(cronError('0 24 * * *')).toBe('bad hour "24"');
    expect(cronError('*/0 * * * *')).toBe('bad minute "*/0"');
    expect(cronError('0 9 * * mon')).toBe('bad day of week "mon"');
  });
});

describe('events', () => {
  it('parses each kind and rejects the rest', () => {
    expect(parseEvent('git:post-commit')).toEqual({ event: 'git:post-commit' });
    expect(parseEvent('file:src/**/*.ts')).toEqual({ event: 'file:src/**/*.ts' });
    expect(parseEvent('schedule: 0 9 * * 1 ')).toEqual({ event: 'schedule:0 9 * * 1' });
    expect(parseEvent('claude:stop')).toEqual({ event: 'claude:stop' });
    expect(parseEvent('git:pre-rebase')).toHaveProperty('error');
    expect(parseEvent('file:')).toHaveProperty('error');
    expect(parseEvent('cron:x')).toHaveProperty('error');
  });
});

describe('git hooks', () => {
  it('adds a block to an existing hook, refreshes it, and removes only its own lines', () => {
    const repo = fixtureRepo();
    try {
      const file = join(repo.dir, '.git', 'hooks', 'post-commit');
      writeFileSync(file, '#!/bin/sh\necho mine\n');
      installGitHook(repo.dir, 'post-commit', '/opt/rfx.mjs');
      installGitHook(repo.dir, 'post-commit', '/opt/rfx.mjs');
      const text = readFileSync(file, 'utf8');
      expect(text.startsWith('#!/bin/sh\necho mine\n')).toBe(true);
      expect(text.match(/>>> reflex/g)).toHaveLength(1);
      expect(text).toContain('trigger git:post-commit >/dev/null 2>&1 &');
      removeGitHook(repo.dir, 'post-commit');
      expect(readFileSync(file, 'utf8').trim()).toBe('#!/bin/sh\necho mine');
    } finally {
      repo.cleanup();
    }
  });
});

describe('paths', () => {
  it('treats spellings of the same folder as the same', async () => {
    const { samePath } = await import('../src/triggers.ts');
    const { mkdtempSync, realpathSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'rfx-same-'));
    expect(samePath(dir, `${realpathSync(dir)}/`)).toBe(true);
    expect(samePath(dir, join(dir, '..'))).toBe(false);
    if (process.platform === 'win32') expect(samePath(dir, dir.toUpperCase())).toBe(true);
  });
});
