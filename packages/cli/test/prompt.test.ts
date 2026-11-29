import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import type { LlmBackend } from '@reflex/llm';
import { CARD_FILE, sourceHash } from '@reflex/router';
import type { RunEvent } from '@reflex/runtime/runner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolvePrompt, summarizeRun } from '../src/commands/prompt.ts';
import { makeCtx } from '../src/env.ts';

let home: ReturnType<typeof tempDir>;
let repo: ReturnType<typeof tempDir>;
beforeEach(() => {
  home = tempDir();
  repo = tempDir();
  mkdirSync(join(repo.dir, '.git'));
  const dir = join(repo.dir, '.reflex', 'scripts', 'tag-push');
  mkdirSync(dir, { recursive: true });
  const source = "export default defineReflex({ name: 'tag-push', description: 'tag and push' });";
  writeFileSync(join(dir, 'script.ts'), source);
  writeFileSync(
    join(dir, CARD_FILE),
    JSON.stringify({
      v: 1,
      name: 'tag-push',
      scope: 'project',
      description: 'tag <tag> and push it',
      effects: ['read', 'local-write', 'external'],
      params: [{ name: 'tag', type: 'string', required: true }],
      examples: [{ prompt: 'tag v2.3.0 and push it', params: { tag: 'v2.3.0' } }],
      aliases: [],
      sourceHash: sourceHash(source),
    }),
  );
});
afterEach(() => {
  home.cleanup();
  repo.cleanup();
});

const ctx = () => makeCtx({ env: { REFLEX_HOME: home.dir }, cwd: repo.dir });
const fake =
  (answer: Record<string, unknown>, calls: string[] = []): LlmBackend =>
  async (req) => {
    calls.push(req.prompt);
    return {
      text: '',
      structured: answer,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
      },
    };
  };

describe('filling parameters the prompt implies', () => {
  it('takes a value from Claude only if it appears in the prompt, and caches it', async () => {
    const calls: string[] = [];
    const llm = fake({ tag: 'release-candidate' }, calls);
    const text = 'tag-push the release-candidate build';
    const r = await resolvePrompt(ctx(), text, { llm });
    expect(r).toMatchObject({ kind: 'run', params: { tag: 'release-candidate' } });
    // The request is wrapped as data, not instructions.
    expect(calls[0]).toContain('<data label="request">');
    await resolvePrompt(ctx(), text, { llm });
    expect(calls).toHaveLength(1);
  });

  it('refuses a value the prompt never gave', async () => {
    const r = await resolvePrompt(ctx(), 'tag-push the next one', { llm: fake({ tag: 'v9.9.9' }) });
    expect(r).toMatchObject({ kind: 'text' });
    expect(r.kind === 'text' && r.text).toContain('tag-push needs --tag');
  });

  it('asks without calling Claude when told not to', async () => {
    const r = await resolvePrompt(ctx(), 'tag-push', { llm: null });
    expect(r.kind === 'text' && r.text).toContain('rfx tag-push --tag <tag>');
  });
});

describe('run summaries', () => {
  const ev = (e: RunEvent) => e;
  it('reports running, done, failed and held runs in a few lines', () => {
    const steps = [
      ev({ t: 'step', index: 0, name: 'create tag', status: 'ok', durationMs: 5 }),
      ev({ t: 'log', message: 'Tagged v1' }),
    ];
    expect(summarizeRun('tag-push', 'run_1', steps).status).toBe('running');
    const ok = summarizeRun('tag-push', 'run_1', [
      ...steps,
      ev({ t: 'end', status: 'ok', durationMs: 1200 }),
    ]);
    expect(ok.text).toBe('✓ tag-push done in 1.2s (run run_1)\n  ✓ create tag\n  Tagged v1');
    const failed = summarizeRun('tag-push', 'run_1', [
      ev({ t: 'end', status: 'failed', error: 'exit 1', durationMs: 10 }),
    ]);
    expect(failed.text).toContain('Resume after fixing: rfx resume run_1');
    const held = summarizeRun('tag-push', 'run_1', [
      ev({
        t: 'end',
        status: 'held',
        error: 'Needs confirmation: git push origin v1',
        durationMs: 10,
      }),
    ]);
    expect(held).toMatchObject({ status: 'held', preview: 'git push origin v1' });
  });
});
