import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Episode } from '@reflex/core/ir';
import { describe, expect, it } from 'vitest';
import { withoutAttribution } from '../src/attribution.ts';
import { compileEpisode } from '../src/compile.ts';
import { segment } from '../src/segment.ts';
import { compileCluster } from '../src/unify.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

const CLAUDE = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>';
const PERSON = 'Co-Authored-By: Sam Lee <sam@example.com>';
const SESSION = 'Claude-Session: https://claude.ai/code/session_abc123';
const FOOTER = '🤖 Generated with [Claude Code](https://claude.com/claude-code)';

describe('withoutAttribution', () => {
  const heredoc = (body: string) => `git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)" && git tag v1`;
  const here = (body: string) => `git commit -q -m @'\n${body}\n'@; if ($?) { git tag v1 }`;

  it.each([
    [
      'its own -m',
      `git commit -q -m "fix: a" -m "${CLAUDE}" && git tag v1`,
      'git commit -q -m "fix: a" && git tag v1',
    ],
    ['its own -m after -am', `git commit -am 'fix: a' -m '${CLAUDE}'`, "git commit -am 'fix: a'"],
    [
      '--message=',
      `git commit --message="fix: a" --message="${CLAUDE}"`,
      'git commit --message="fix: a"',
    ],
    ['--trailer', `git commit --trailer "${CLAUDE}" -m "fix: a"`, 'git commit -m "fix: a"'],
    ['a multi-line message', `git commit -m "fix: a\n\n${CLAUDE}"`, 'git commit -m "fix: a"'],
    ['a heredoc', heredoc(`fix: a\n\nWhy.\n\n${CLAUDE}`), heredoc('fix: a\n\nWhy.')],
    ['a PowerShell here-string', here(`fix: a\n\n${CLAUDE}`), here('fix: a')],
    [
      'Windows line ends',
      `git commit -m @'\r\nfix: a\r\n\r\n${CLAUDE}\r\n'@`,
      "git commit -m @'\r\nfix: a\r\n'@",
    ],
    [
      'the footer and session link',
      heredoc(`fix: a\n\n${FOOTER}\n\n${CLAUDE}\n${SESSION}`),
      heredoc('fix: a'),
    ],
    ['escaped line breaks', `git commit -m $'fix: a\\n\\n${CLAUDE}'`, "git commit -m $'fix: a'"],
    ['PowerShell line breaks', `git commit -m "fix: a\`n\`n${CLAUDE}"`, 'git commit -m "fix: a"'],
    [
      'a message variable',
      `$m = @'\nfix: a\n\n${CLAUDE}\n'@; git commit -m $m`,
      "$m = @'\nfix: a\n'@; git commit -m $m",
    ],
    ['git -C', `git -C sub commit -m "fix: a" -m "${CLAUDE}"`, 'git -C sub commit -m "fix: a"'],
    [
      'a person before Claude',
      heredoc(`fix: a\n\n${PERSON}\n${CLAUDE}`),
      heredoc(`fix: a\n\n${PERSON}`),
    ],
    [
      'a person after Claude',
      heredoc(`fix: a\n\n${CLAUDE}\n${PERSON}`),
      heredoc(`fix: a\n\n${PERSON}`),
    ],
  ])('removes the line: %s', (_, command, expected) => {
    expect(withoutAttribution(command)).toBe(expected);
  });

  it.each([
    ['a person', `git commit -m "fix: a" -m "${PERSON}"`],
    ['a person called Claude', 'git commit -m "x" -m "Co-Authored-By: Claude M <cm@example.com>"'],
    ['a message about the line', 'git commit -m "docs: explain Co-Authored-By: Claude lines"'],
    ['no commit', `cat > NOTES.md <<'EOF'\nnotes\n\n${CLAUDE}\nEOF`],
    ['a search for commits', `git log --grep "${CLAUDE}"`],
    ['the only message', `git commit -m "${CLAUDE}"`],
  ])('leaves alone: %s', (_, command) => {
    expect(withoutAttribution(command)).toBe(command);
  });

  it('leaves a command git accepts, with the message and the person kept', () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'rfx-attr-'));
    try {
      const run = (command: string) =>
        execFileSync('bash', ['-c', command], { cwd: dir, encoding: 'utf8' });
      run('git init -q && git config user.name T && git config user.email t@example.com');
      const message = `fix: a\n\nWhy.\n\n${FOOTER}\n\n${CLAUDE}\n${PERSON}\n${SESSION}`;
      run(withoutAttribution(`git commit -q --allow-empty -m "$(cat <<'EOF'\n${message}\nEOF\n)"`));
      expect(run('git log -1 --format=%B').trim()).toBe(`fix: a\n\nWhy.\n\n${PERSON}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('compiled scripts', () => {
  const release = (version: string, commit: string, session: string): Episode =>
    segment(
      new SessionBuilder(session)
        .start()
        .prompt(`release ${version}`)
        .read('package.json', `{\n  "version": "1.0.0"\n}\n`)
        .edit('package.json', '"version": "1.0.0"', `"version": "${version}"`)
        .bash(commit)
        .stop().lines,
      { root: ROOT },
    )[0]!;

  it('leave the line out of the script, the reference and the recorded shell calls', async () => {
    const ep = release('1.1.0', `git add -A && git commit -m "release 1.1.0" -m "${CLAUDE}"`, 's1');
    const r = await compileEpisode(ep);
    if (!r.ok) throw new Error(r.reason);
    for (const text of [r.source, r.literalSource, JSON.stringify(r.cassette)])
      expect(text).not.toMatch(/co-authored-by/i);
    expect(r.source).toContain('git commit -m');
    // The stored recording itself is not changed.
    expect(JSON.stringify(ep)).toContain(CLAUDE);
  });

  it('merge a run that had the line with one that did not', () => {
    const r = compileCluster([
      release('1.1.0', `git add -A && git commit -m "release 1.1.0" -m "${CLAUDE}"`, 's1'),
      release('1.2.0', 'git add -A && git commit -m "release 1.2.0"', 's2'),
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.episodes).toHaveLength(2);
    expect(r.source).not.toMatch(/co-authored-by/i);
    expect(r.plan.bindings.filter((b) => b.kind === 'judgment')).toEqual([]);
  });
});
