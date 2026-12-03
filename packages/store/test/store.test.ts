import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capture } from '@reflex/capture';
import { tempDir } from '@reflex/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseJournal, Store } from '../src/store.ts';

let home: { dir: string; cleanup: () => void };
let repo: { dir: string; cleanup: () => void };
let store: Store;

const journal = () => join(home.dir, 'journal');

function record(session: string, events: [string, Record<string, unknown>][], t0 = 1000): void {
  events.forEach(([event, extra], i) => {
    capture(event, JSON.stringify({ session_id: session, cwd: repo.dir, ...extra }), {
      env: { REFLEX_HOME: home.dir },
      now: t0 + i,
    });
  });
}

beforeEach(() => {
  home = tempDir();
  repo = tempDir();
  mkdirSync(join(repo.dir, '.git'));
  writeFileSync(join(repo.dir, 'package.json'), '{}');
  store = new Store(join(home.dir, 'reflex.db'));
});
afterEach(() => {
  store.close();
  home.cleanup();
  repo.cleanup();
});

const TASK: [string, Record<string, unknown>][] = [
  ['session-start', { source: 'startup' }],
  ['user-prompt-submit', { prompt: 'bump the version' }],
  [
    'post-tool-use',
    {
      tool_name: 'Bash',
      tool_input: { command: 'npm version patch' },
      tool_response: { stdout: 'v1.0.1', stderr: '' },
    },
  ],
  ['stop', { last_assistant_message: 'Now at v1.0.1' }],
];

describe('store', () => {
  it('ingests journals into sessions and episodes', () => {
    record('s-1', TASK);
    const r = store.ingestAll(journal());
    expect(r).toEqual({ files: 1, sessionsUpdated: 1, linesAdded: 4, malformed: 0 });
    const [s] = store.listSessions();
    expect(s).toMatchObject({ id: 's-1', root: repo.dir, prompts: 1, actions: 1, episodes: 1 });
    const [ep] = store.episodes('s-1');
    expect(ep!.intent).toBe('bump the version');
    expect(ep!.repo.markers).toContain('package.json');
    expect(ep!.actions[0]!.effect).toBe('local-write');
  });

  it('measures what each task cost from the Claude Code transcript, subagents included', () => {
    const transcript = join(home.dir, 'abc.jsonl');
    const msg = (id: string, at: number, input: number) =>
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date(at).toISOString(),
        message: {
          id,
          model: 'claude-sonnet-5-5',
          usage: { input_tokens: input, output_tokens: 10 },
        },
      });
    writeFileSync(
      transcript,
      [msg('a', 1002, 100), msg('a', 1002, 100), msg('b', 6000, 7)].join('\n'),
    );
    mkdirSync(join(home.dir, 'abc', 'subagents'), { recursive: true });
    writeFileSync(join(home.dir, 'abc', 'subagents', 'agent-1.jsonl'), msg('c', 1003, 50));
    record('s-1', [
      ['session-start', { source: 'startup', transcript_path: transcript }],
      ...TASK.slice(1),
    ]);
    record('s-1', [['user-prompt-submit', { prompt: 'write the weekly report' }]], 5000);
    store.ingestAll(journal());
    const [first, second] = store.episodes('s-1');
    expect(first!.baseline).toMatchObject({ inputTokens: 150, outputTokens: 20, estimated: false });
    expect(first!.baseline.costUsd).toBeCloseTo((150 * 2 + 20 * 10) / 1e6, 12);
    expect(second!.baseline).toMatchObject({ inputTokens: 7, estimated: false });
  });

  it('keeps the placeholder when the transcript is gone', () => {
    record('s-1', [
      ['session-start', { source: 'startup', transcript_path: join(home.dir, 'missing.jsonl') }],
      ...TASK.slice(1),
    ]);
    store.ingestAll(journal());
    expect(store.episodes('s-1')[0]!.baseline.estimated).toBe(true);
  });

  it('is idempotent: ingesting twice adds nothing', () => {
    record('s-1', TASK);
    store.ingestAll(journal());
    const again = store.ingestAll(journal());
    expect(again.linesAdded).toBe(0);
    expect(again.sessionsUpdated).toBe(0);
    const count = store.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number };
    expect(count.n).toBe(4);
    expect(store.episodes('s-1')).toHaveLength(1);
  });

  it('picks up appended events and re-segments', () => {
    record('s-1', TASK);
    store.ingestAll(journal());
    record('s-1', [['user-prompt-submit', { prompt: 'write the weekly report' }]], 5000);
    const r = store.ingestAll(journal());
    expect(r.linesAdded).toBe(1);
    expect(store.episodes('s-1')).toHaveLength(2);
  });

  it('skips malformed and partial lines', () => {
    record('s-1', TASK);
    appendFileSync(join(journal(), 's-1.jsonl'), 'not json\n{"event":"stop","ts":9,"sess');
    const r = store.ingestAll(journal());
    expect(r.malformed).toBe(1);
    expect(r.linesAdded).toBe(4);
    expect(parseJournal('{"a":1}\n').malformed).toBe(1);
  });

  it('finds sessions by prefix and forgets them', () => {
    record('abc-123', TASK);
    record('abd-456', TASK, 2000);
    store.ingestAll(journal());
    expect(store.findSession('abc')?.id).toBe('abc-123');
    expect(store.findSession('ab')).toBeNull();
    expect(store.findSession('abd-456')?.id).toBe('abd-456');
    expect(store.forgetSession('abc-123', journal())).toBe(true);
    expect(existsSync(join(journal(), 'abc-123.jsonl'))).toBe(false);
    expect(store.listSessions().map((s) => s.id)).toEqual(['abd-456']);
    expect(store.episodes('abc-123')).toEqual([]);
    expect(store.forgetSession('nope', journal())).toBe(false);
    expect(store.recentEpisodes(5)).toHaveLength(1);
  });

  it('records runs', () => {
    store.recordRun({
      id: 'r1',
      script: 'x',
      scope: 'project',
      mode: 'live',
      status: 'running',
      startedAt: 1,
      endedAt: null,
      params: { a: 1 },
      journal: '/j',
      error: null,
    });
    store.recordRun({
      id: 'r1',
      script: 'x',
      scope: 'project',
      mode: 'live',
      status: 'ok',
      startedAt: 1,
      endedAt: 2,
      params: { a: 1 },
      journal: '/j',
      error: null,
    });
    expect(store.listRuns()).toEqual([
      {
        id: 'r1',
        script: 'x',
        scope: 'project',
        mode: 'live',
        status: 'ok',
        startedAt: 1,
        endedAt: 2,
        params: { a: 1 },
        journal: '/j',
        error: null,
      },
    ]);
  });

  it('survives reopening (migrations run once)', () => {
    record('s-1', TASK);
    store.ingestAll(journal());
    store.close();
    store = new Store(join(home.dir, 'reflex.db'));
    expect(store.listSessions()).toHaveLength(1);
  });
});
