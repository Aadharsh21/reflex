import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JournalLine } from '@reflex/core/journal';
import { tempDir } from '@reflex/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { capture, limitSize, loadIgnore, readGitHead } from '../src/capture.ts';

const HOOK = fileURLToPath(new URL('../../plugin/dist/hook.mjs', import.meta.url));
const FAKE_TOKEN = ['gh', 'p_', 'FAKEfakeFAKEfake0123456789abcdefABCD'].join('');

let home: { dir: string; cleanup: () => void };
let repo: { dir: string; cleanup: () => void };
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  home = tempDir();
  repo = tempDir();
  env = { REFLEX_HOME: home.dir };
});
afterEach(() => {
  home.cleanup();
  repo.cleanup();
});

function payload(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: 'sess-1',
    cwd: repo.dir,
    transcript_path: '/x.jsonl',
    ...extra,
  });
}

function lines(session = 'sess-1'): JournalLine[] {
  const f = join(home.dir, 'journal', `${session}.jsonl`);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as JournalLine);
}

describe('capture', () => {
  it('appends one redacted line per tool call', () => {
    const r = capture(
      'post-tool-use',
      payload({
        tool_name: 'Bash',
        tool_use_id: 'tu1',
        tool_input: { command: `git push https://x:${FAKE_TOKEN}@github.com/a/b` },
        tool_response: { stdout: 'ok', stderr: '', interrupted: false },
        duration_ms: 42,
      }),
      { env, now: 1000 },
    );
    expect(r.status).toBe('written');
    const [line] = lines();
    expect(line!.event).toBe('post-tool-use');
    expect(line!.ts).toBe(1000);
    expect(line!.data.tool).toBe('Bash');
    expect(line!.data.durationMs).toBe(42);
    expect(JSON.stringify(line)).not.toContain(FAKE_TOKEN);
    expect(line!.data.redactions).toBe(1);
  });

  it('records each event type', () => {
    capture('session-start', payload({ source: 'startup' }), { env });
    capture('user-prompt-submit', payload({ prompt: 'bump the version' }), { env });
    capture(
      'post-tool-use-failure',
      payload({ tool_name: 'Bash', tool_input: { command: 'x' }, error: 'boom' }),
      { env },
    );
    capture('stop', payload({ last_assistant_message: 'Done.' }), { env });
    capture('session-end', payload({ reason: 'exit' }), { env });
    const l = lines();
    expect(l.map((x) => x.event)).toEqual([
      'session-start',
      'user-prompt-submit',
      'post-tool-use-failure',
      'stop',
      'session-end',
    ]);
    expect(l[1]!.data.prompt).toBe('bump the version');
    expect(l[2]!.data.error).toBe('boom');
    expect(l[3]!.data.lastAssistantMessage).toBe('Done.');
  });

  it('skips when Reflex itself is the caller (recursion guard)', () => {
    const r = capture('user-prompt-submit', payload({ prompt: 'x' }), {
      env: { ...env, REFLEX_INTERNAL: '1' },
    });
    expect(r).toEqual({ status: 'skipped', reason: 'internal' });
    expect(lines()).toHaveLength(0);
  });

  it('skips while paused, and on bad input or unknown events', () => {
    mkdirSync(home.dir, { recursive: true });
    writeFileSync(join(home.dir, 'paused'), '');
    expect(capture('stop', payload(), { env }).status).toBe('skipped');
    const fresh = { REFLEX_HOME: join(home.dir, 'other') };
    expect(capture('stop', 'not json', { env: fresh })).toEqual({
      status: 'skipped',
      reason: 'bad-input',
    });
    expect(capture('stop', '[1]', { env: fresh })).toEqual({
      status: 'skipped',
      reason: 'bad-input',
    });
    expect(capture('nope', payload(), { env: fresh })).toEqual({
      status: 'skipped',
      reason: 'unknown-event',
    });
  });

  it('honors .reflexignore for paths and whole repos', () => {
    mkdirSync(join(repo.dir, '.git'));
    writeFileSync(join(repo.dir, '.reflexignore'), '# private\nsecrets/\n*.pem\n');
    capture(
      'post-tool-use',
      payload({
        tool_name: 'Read',
        tool_input: { file_path: join(repo.dir, 'secrets', 'a.txt') },
        tool_response: 'TOP',
      }),
      { env },
    );
    capture(
      'post-tool-use',
      payload({
        tool_name: 'Bash',
        tool_input: { command: 'cat key.pem' },
        tool_response: { stdout: 'TOP' },
      }),
      { env },
    );
    capture(
      'post-tool-use',
      payload({
        tool_name: 'Read',
        tool_input: { file_path: join(repo.dir, 'src', 'a.ts') },
        tool_response: 'fine',
      }),
      { env },
    );
    const l = lines();
    expect(l).toHaveLength(3);
    expect(l[0]!.data).toEqual({ tool: 'Read', ignored: true });
    expect(l[1]!.data.ignored).toBe(true);
    expect(JSON.stringify(l.slice(0, 2))).not.toContain('TOP');
    expect(l[2]!.data.response).toBe('fine');

    writeFileSync(join(repo.dir, '.reflexignore'), '*\n');
    expect(capture('stop', payload(), { env })).toEqual({
      status: 'skipped',
      reason: 'ignored-repo',
    });
    expect(loadIgnore(join(repo.dir, 'src'))?.root).toBe(repo.dir);
  });

  it('stops looking for .reflexignore at the repo root', () => {
    mkdirSync(join(repo.dir, 'inner', '.git'), { recursive: true });
    writeFileSync(join(repo.dir, '.reflexignore'), '*\n');
    expect(loadIgnore(join(repo.dir, 'inner'))).toBeNull();
  });

  it('truncates large strings to a digest with head and tail', () => {
    const big = 'a'.repeat(5000) + 'b'.repeat(20000) + 'c'.repeat(5000);
    const out = limitSize({ x: [big], n: 1 }) as {
      x: [{ truncated: boolean; bytes: number; head: string; tail: string }];
    };
    expect(out.x[0].truncated).toBe(true);
    expect(out.x[0].bytes).toBe(30000);
    expect(out.x[0].head.startsWith('aaa')).toBe(true);
    expect(out.x[0].tail.endsWith('ccc')).toBe(true);
  });

  it('reads git HEAD without spawning git', () => {
    mkdirSync(join(repo.dir, '.git', 'refs', 'heads'), { recursive: true });
    writeFileSync(join(repo.dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    expect(readGitHead(repo.dir)).toBeNull(); // no commit yet
    const [a, b] = ['a1'.repeat(20), 'b2'.repeat(20)];
    writeFileSync(join(repo.dir, '.git', 'refs', 'heads', 'main'), `${a}\n`);
    expect(readGitHead(repo.dir)).toBe(a);
    writeFileSync(join(repo.dir, '.git', 'HEAD'), `${b}\n`);
    expect(readGitHead(repo.dir)).toBe(b);
  });
});

describe('hook bundle', () => {
  function run(event: string, input: string, extraEnv: Record<string, string> = {}) {
    return spawnSync(process.execPath, [HOOK, event], {
      input,
      env: { ...process.env, REFLEX_HOME: home.dir, REFLEX_INTERNAL: '', ...extraEnv },
      encoding: 'utf8',
    });
  }

  it('writes a journal line, prints nothing on stdout and exits 0', () => {
    const r = run('user-prompt-submit', payload({ prompt: 'hello' }));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(lines()[0]!.data.prompt).toBe('hello');
  });

  it('never journals when REFLEX_INTERNAL=1 (as a hole call would set)', () => {
    const r = run('user-prompt-submit', payload({ prompt: 'internal' }), { REFLEX_INTERNAL: '1' });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(lines()).toHaveLength(0);
  });

  it('survives garbage input', () => {
    const r = run('post-tool-use', '\u0000garbage');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('is dependency-free', () => {
    const src = readFileSync(HOOK, 'utf8');
    const imports = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(imports.every((i) => i!.startsWith('node:'))).toBe(true);
  });
});
