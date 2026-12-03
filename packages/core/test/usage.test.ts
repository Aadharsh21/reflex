import { describe, expect, it } from 'vitest';
import {
  messageCost,
  priceOf,
  totalTokens,
  transcriptMessages,
  usageByWindow,
} from '../src/usage.ts';

const line = (o: Record<string, unknown>) => JSON.stringify(o);
const assistant = (
  id: string,
  ts: string,
  usage: Record<string, unknown>,
  model = 'claude-sonnet-5-5-20261001',
  extra = {},
) =>
  line({
    type: 'assistant',
    timestamp: ts,
    requestId: `req_${id}`,
    message: { id, model, usage },
    ...extra,
  });

describe('prices', () => {
  it('finds a model by id, dated id, alias or cloud prefix', () => {
    expect(priceOf('claude-sonnet-5-5-20261001')?.key).toBe('sonnet-5-5');
    expect(priceOf('claude-sonnet-5')?.key).toBe('sonnet-5');
    expect(priceOf('claude-opus-4-1-20250805')?.key).toBe('opus-4');
    expect(priceOf('claude-opus-4-6')?.key).toBe('opus-4-6');
    expect(priceOf('us.claude-haiku-4-5')?.key).toBe('haiku-4-5');
    expect(priceOf('opus')?.key).toBe('opus-5-5');
    expect(priceOf('claude-opus-5-5[1m]')?.key).toBe('opus-5-5');
    expect(priceOf('gpt-x')).toBeNull();
  });

  it('prices every token kind, Haiku 5.5 long prompts and fast mode', () => {
    const u = {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWrite5mTokens: 1_000_000,
      cacheWrite1hTokens: 1_000_000,
    };
    // Sonnet 5.5: 2 + 10 + 0.10 + 2.50 + 4
    expect(messageCost('claude-sonnet-5-5', u)).toBeCloseTo(18.6, 6);
    const short = {
      inputTokens: 50_000,
      outputTokens: 1000,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
    };
    expect(messageCost('claude-haiku-5-5', short)).toBeCloseTo(
      (50_000 * 0.1 + 1000 * 0.5) / 1e6,
      9,
    );
    const long = { ...short, cacheReadTokens: 60_000 };
    expect(messageCost('claude-haiku-5-5', long)).toBeCloseTo(
      (50_000 * 0.5 + 1000 * 2.5 + 60_000 * 0.05) / 1e6,
      9,
    );
    const o = {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
    };
    expect(messageCost('claude-opus-5-5', o, true)).toBeCloseTo(8, 6);
    expect(messageCost('claude-sonnet-5-5', o, true)).toBeCloseTo(2, 6);
    expect(messageCost('mystery', o)).toBeNull();
  });
});

describe('transcripts', () => {
  const text = [
    line({ type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { content: 'hi' } }),
    // One response written as two lines (two content blocks) with the same usage.
    assistant('m1', '2026-12-01T10:00:05Z', {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 200,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 200 },
    }),
    assistant('m1', '2026-12-01T10:00:06Z', {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 200,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 200 },
    }),
    assistant('m2', '2026-12-01T10:05:00Z', {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 40,
    }),
    assistant('x', '2026-12-01T10:05:01Z', { input_tokens: 0, output_tokens: 0 }, '<synthetic>'),
    '{broken',
    assistant(
      'm3',
      '2026-12-01T11:00:00Z',
      { input_tokens: 7, output_tokens: 3, speed: 'fast' },
      'claude-opus-5-5',
    ),
  ].join('\n');

  it('reads each model call once, with its cache split', () => {
    const msgs = transcriptMessages(text);
    expect(
      msgs.map((m) => [
        m.usage.inputTokens,
        m.usage.cacheWrite1hTokens,
        m.usage.cacheWrite5mTokens,
        m.fast,
      ]),
    ).toEqual([
      [100, 200, 0, false],
      [10, 0, 40, false],
      [7, 0, 0, true],
    ]);
  });

  it('sums calls into task windows, and leaves empty windows unmeasured', () => {
    const msgs = transcriptMessages(text);
    const [a, b, c] = usageByWindow(msgs, [
      Date.parse('2026-12-01T10:00:00Z'),
      Date.parse('2026-12-01T10:30:00Z'),
      Date.parse('2026-12-01T12:00:00Z'),
    ]);
    expect(a).toMatchObject({
      inputTokens: 110,
      outputTokens: 55,
      cacheReadTokens: 1000,
      cacheWriteTokens: 240,
      estimated: false,
    });
    expect(a!.costUsd).toBeCloseTo((110 * 2 + 55 * 10 + 1000 * 0.1 + 200 * 4 + 40 * 2.5) / 1e6, 12);
    expect(totalTokens(a!)).toBe(1405);
    expect(b).toMatchObject({ inputTokens: 7, outputTokens: 3 });
    expect(c).toBeNull();
    // A call before the first window belongs to no task.
    expect(usageByWindow(msgs, [Date.parse('2026-12-01T10:04:00Z')])[0]).toMatchObject({
      inputTokens: 17,
    });
  });

  it('leaves out the cost when a model has no known price', () => {
    const t = assistant('z', '2026-12-01T10:00:00Z', { input_tokens: 5 }, 'claude-future-9');
    const [u] = usageByWindow(transcriptMessages(t), [0]);
    expect(u).toMatchObject({ inputTokens: 5, estimated: false });
    expect(u!.costUsd).toBeUndefined();
  });
});
