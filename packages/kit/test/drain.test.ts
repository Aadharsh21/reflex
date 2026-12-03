import { describe, expect, it } from 'vitest';
import {
  LogReader,
  levelOf,
  mask,
  parseLine,
  rankClusters,
  summarizeLog,
  templateText,
  worstLevel,
} from '../src/drain.ts';

describe('log parsing', () => {
  it('masks variable parts', () => {
    expect(
      mask(
        'user 42 from 10.0.0.1:8080 took 35ms at 2026-01-02T03:04:05Z id 3f2a9c1e-1111-2222-3333-444455556666 sha a1b2c3d4e5f60718',
      ),
    ).toBe('user <NUM> from <IP> took <NUM> at <TS> id <UUID> sha <HEX>');
  });

  it('reads levels and times from common prefixes and JSON lines', () => {
    expect(parseLine('2026-01-02 03:04:05,123 ERROR [db] connection lost')).toMatchObject({
      level: 'error',
      message: '[db] connection lost',
      time: Date.parse('2026-01-02T03:04:05.123'),
    });
    expect(parseLine('[WARN] disk at 91%').level).toBe('warn');
    expect(parseLine('ts=1 level=error msg="boom"').level).toBe('error');
    expect(
      parseLine('{"level":50,"time":1767323045000,"msg":"failed","err":{"message":"ECONNRESET"}}'),
    ).toMatchObject({ level: 'error', message: 'failed: ECONNRESET', time: 1767323045000 });
    expect(levelOf('W')).toBe('warn');
    expect(levelOf(undefined)).toBe('unknown');
  });
});

describe('Drain', () => {
  const log = [
    '2026-01-02T10:00:00Z INFO request GET /users/1 took 12ms',
    '2026-01-02T10:00:01Z INFO request GET /users/2 took 15ms',
    '2026-01-02T10:00:02Z ERROR connection to 10.0.0.5:5432 timed out after 3000 ms',
    'java.net.SocketTimeoutException: timeout',
    '    at com.db.Pool.get(Pool.java:42)',
    '2026-01-02T10:00:03Z INFO request GET /orders/9 took 8ms',
    '2026-01-02T10:00:04Z ERROR connection to 10.0.0.6:5432 timed out after 3000 ms',
    '2026-01-02T10:00:05Z WARN cache miss for key session:abc',
    '',
  ].join('\n');

  it('groups lines into templates and attaches stack traces', () => {
    const s = summarizeLog(log);
    expect(s.entries).toBe(6);
    expect(s.levels).toEqual({ info: 3, error: 2, warn: 1 });
    const ranked = rankClusters(s.clusters);
    expect(worstLevel(ranked[0]!)).toBe('error');
    expect(templateText(ranked[0]!)).toBe('connection to <IP> timed out after <NUM> ms');
    expect(ranked[0]!.count).toBe(2);
    const req = ranked.find((c) => templateText(c).startsWith('request'))!;
    expect(templateText(req)).toBe('request GET <*> took <NUM>');
    expect(req.count).toBe(3);
    expect(s.last! - s.first!).toBe(5000);
  });

  it('keeps memory to templates on a long stream', () => {
    const r = new LogReader();
    for (let i = 0; i < 50_000; i++)
      r.push(`INFO worker ${i % 7} processed job ${i} in ${i % 100}ms`);
    const s = r.finish();
    expect(s.entries).toBe(50_000);
    expect(s.clusters.length).toBe(1);
    expect(templateText(s.clusters[0]!)).toBe('worker <NUM> processed job <NUM> in <NUM>');
  });
});
