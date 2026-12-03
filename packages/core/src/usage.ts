// What Claude spent on a task, read from Claude Code's own transcript, and what that costs at API
// prices. This is the baseline Reflex savings are measured against.
import type { TokenUsage } from './ir.ts';

/** USD per million tokens. */
export interface Price {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

/**
 * From https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-03). Matched by
 * the start of the model id after "claude-", longest first. Standard (global) pricing; fast mode
 * doubles input and output on the models that have it.
 */
export const PRICES_AS_OF = '2026-12-03';
const P = (input: number, output: number, cacheRead: number): Price => ({
  input,
  output,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
  cacheRead,
});
export const PRICES: [prefix: string, price: Price][] = [
  ['fable-5-2', P(8, 40, 0.2)],
  ['mythos-5-2', P(8, 40, 0.2)],
  ['fable-5-1', P(10, 50, 0.25)],
  ['mythos-5-1', P(10, 50, 0.25)],
  ['fable-5', P(10, 50, 1)],
  ['mythos-5', P(10, 50, 1)],
  ['opus-5-5', P(4, 20, 0.2)],
  ['opus-5', P(5, 25, 0.5)],
  ['opus-4-8', P(5, 25, 0.5)],
  ['opus-4-7', P(5, 25, 0.5)],
  ['opus-4-6', P(5, 25, 0.5)],
  ['opus-4-5', P(5, 25, 0.5)],
  ['opus-4', P(15, 75, 1.5)],
  ['sonnet-5-5', P(2, 10, 0.1)],
  ['sonnet-5', P(2, 10, 0.2)],
  ['sonnet-4', P(3, 15, 0.3)],
  ['haiku-5-5', P(0.1, 0.5, 0.01)],
  ['haiku-4-5', P(1, 5, 0.1)],
];
/** Haiku 5.5 prompts over 100,000 tokens (cache included) pay five times as much. */
const HAIKU_55_LONG = P(0.5, 2.5, 0.05);
const FAST: Record<string, number> = {
  'fable-5-2': 2,
  'mythos-5-2': 2,
  'opus-5-5': 2,
  'opus-5': 2,
};

/** The price row for a model id ("claude-sonnet-5-5-20261001", "sonnet", "opus[1m]"), or null. */
export function priceOf(model: string): { key: string; price: Price } | null {
  const id = model
    .toLowerCase()
    .replace(/^(?:anthropic\.|us\.|eu\.)?claude-/, '')
    .replace(/\[.*\]$/, '');
  const sorted = [...PRICES].sort((a, b) => b[0].length - a[0].length);
  for (const [key, price] of sorted)
    if (id === key || id.startsWith(`${key}-`) || id.startsWith(`${key}@`)) return { key, price };
  // Aliases ("sonnet", "opus", "haiku"): the newest of that family.
  for (const fam of ['fable', 'mythos', 'opus', 'sonnet', 'haiku'])
    if (id === fam) return priceOf(PRICES.find(([k]) => k.startsWith(fam))![0]);
  return null;
}

export interface MessageUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
}

/** API-equivalent cost of one message, or null for a model with no known price. */
export function messageCost(model: string, u: MessageUsage, fast = false): number | null {
  const row = priceOf(model);
  if (!row) return null;
  const prompt = u.inputTokens + u.cacheReadTokens + u.cacheWrite5mTokens + u.cacheWrite1hTokens;
  const p = row.key === 'haiku-5-5' && prompt > 100_000 ? HAIKU_55_LONG : row.price;
  const speed = fast ? (FAST[row.key] ?? 1) : 1;
  return (
    (u.inputTokens * p.input * speed +
      u.outputTokens * p.output * speed +
      u.cacheReadTokens * p.cacheRead +
      u.cacheWrite5mTokens * p.cacheWrite5m +
      u.cacheWrite1hTokens * p.cacheWrite1h) /
    1_000_000
  );
}

export interface TranscriptMessage {
  /** Epoch milliseconds. */
  at: number;
  model: string;
  usage: MessageUsage;
  fast: boolean;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Model calls in a Claude Code transcript (JSONL), one per API response. Claude Code writes one
 * line per content block with the same usage, so lines are de-duplicated by message id (and
 * request id). Synthetic messages (errors, interruptions) and broken lines are skipped.
 */
export function transcriptMessages(text: string): TranscriptMessage[] {
  const seen = new Set<string>();
  const out: TranscriptMessage[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (d.type !== 'assistant') continue;
    const m = d.message as Record<string, unknown> | undefined;
    const u = m?.usage as Record<string, unknown> | undefined;
    const model = typeof m?.model === 'string' ? m.model : '';
    if (!u || !model || model.startsWith('<')) continue;
    const key = `${String(m?.id ?? '')}|${String(d.requestId ?? '')}`;
    if (key !== '|') {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const at = typeof d.timestamp === 'string' ? Date.parse(d.timestamp) : Number.NaN;
    if (Number.isNaN(at)) continue;
    const split = u.cache_creation as Record<string, unknown> | undefined;
    const w1h = num(split?.ephemeral_1h_input_tokens);
    const w5m = split ? num(split.ephemeral_5m_input_tokens) : num(u.cache_creation_input_tokens);
    out.push({
      at,
      model,
      fast: u.speed === 'fast',
      usage: {
        inputTokens: num(u.input_tokens),
        outputTokens: num(u.output_tokens),
        cacheReadTokens: num(u.cache_read_input_tokens),
        // Older lines only give the total: count it as 5-minute writes.
        cacheWrite5mTokens: split && w1h + w5m === 0 ? num(u.cache_creation_input_tokens) : w5m,
        cacheWrite1hTokens: w1h,
      },
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Sum the messages that fall in each window [start, next start) into a measured TokenUsage.
 * A window with no messages gets null (not measured), never zero.
 */
export function usageByWindow(
  messages: TranscriptMessage[],
  starts: number[],
): (TokenUsage | null)[] {
  return starts.map((start, i) => {
    const end = starts[i + 1] ?? Number.POSITIVE_INFINITY;
    const inside = messages.filter((m) => m.at >= start && m.at < end);
    if (!inside.length) return null;
    let cost = 0;
    let priced = true;
    const t = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    for (const m of inside) {
      t.inputTokens += m.usage.inputTokens;
      t.outputTokens += m.usage.outputTokens;
      t.cacheReadTokens += m.usage.cacheReadTokens;
      t.cacheWriteTokens += m.usage.cacheWrite5mTokens + m.usage.cacheWrite1hTokens;
      const c = messageCost(m.model, m.usage, m.fast);
      if (c === null) priced = false;
      else cost += c;
    }
    return { ...t, ...(priced ? { costUsd: cost } : {}), estimated: false };
  });
}

/** All tokens of a usage, the number the dashboard shows. */
export const totalTokens = (
  u: Pick<TokenUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>,
) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
