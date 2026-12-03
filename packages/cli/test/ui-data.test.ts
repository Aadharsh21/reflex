import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCtx } from '../src/env.ts';
import * as data from '../src/ui/data.ts';
import { seedDashboard } from '../src/ui/seed.ts';

const NOW = Date.parse('2026-12-03T18:00:00Z');
let home: { dir: string; cleanup: () => void };
let repo: { dir: string; cleanup: () => void };

beforeEach(() => {
  home = tempDir();
  repo = tempDir();
  mkdirSync(join(repo.dir, '.git'));
});
afterEach(() => {
  home.cleanup();
  repo.cleanup();
});
const ctxFor = () =>
  makeCtx({
    env: { ...process.env, REFLEX_HOME: home.dir, REFLEX_NO_BUILTINS: '1' },
    cwd: repo.dir,
    out: () => {},
    err: () => {},
  });

describe('dashboard data', () => {
  it('is empty, not broken, before anything happened', () => {
    const ctx = ctxFor();
    expect(data.overview(ctx, NOW)).toMatchObject({
      runs: 0,
      saved: { tokens: 0, usd: 0 },
      scripts: 0,
      pendingSuggestions: 0,
      top: [],
    });
    expect(data.overview(ctx, NOW).days).toHaveLength(30);
    expect(data.library(ctx)).toEqual([]);
    expect(data.runs(ctx)).toEqual([]);
    expect(data.holes(ctx)).toEqual([]);
    expect(data.suggestions(ctx)).toEqual([]);
    ctx.done();
  });

  it('measures savings from transcripts: baseline minus what holes spent, per successful run', () => {
    seedDashboard({ home: home.dir, cwd: repo.dir, now: NOW });
    const ctx = ctxFor();
    const lib = data.library(ctx);
    const rel = lib.find((s) => s.name === 'release-patch')!;
    // Two recorded tasks of 0.9x and 1.1x 182,000 input tokens (+10% output): median 200,200.
    expect(rel.baseline).toMatchObject({ tokens: 200_200, from: 2 });
    expect(rel.baseline!.usd).toBeGreaterThan(0);
    expect(rel).toMatchObject({
      runs: 23,
      okRuns: 23,
      cases: 2,
      versions: 1,
      holes: ['write release-notes'],
    });
    expect(rel.effects).toEqual(['read', 'local-write']);
    const runs = data.runs(ctx, { script: 'release-patch', limit: 1000 });
    const spent = runs.reduce((a, r) => a + r.spent.tokens, 0);
    expect(rel.spent.tokens).toBe(spent);
    expect(rel.saved.tokens).toBe(23 * 200_200 - spent);

    const db = lib.find((s) => s.name === 'db-snapshot')!;
    expect(db.okRuns).toBeLessThan(db.runs);
    const failed = data.runs(ctx, { script: 'db-snapshot' }).find((r) => r.status === 'failed')!;
    expect(failed.saved).toBeNull();

    const o = data.overview(ctx, NOW);
    expect(o.runs).toBe(23 + 9 + 41 + 17 + 12);
    expect(o.saved.tokens).toBe(lib.reduce((a, s) => a + s.saved.tokens, 0));
    expect(o.days.reduce((a, d) => a + d.runs, 0)).toBe(o.runs);
    expect(o.top[0]!.saved.usd).toBeGreaterThanOrEqual(o.top[1]!.saved.usd);
    expect(o.pendingSuggestions).toBe(1);
    ctx.done();
  });

  it('shows a run step by step, with its hole calls', () => {
    seedDashboard({ home: home.dir, cwd: repo.dir, now: NOW });
    const ctx = ctxFor();
    const id = data.runs(ctx, { script: 'weekly-report' })[0]!.id;
    const r = data.run(ctx, id)!;
    expect(r.journal.steps.map((s) => [s.name, s.status])).toEqual([
      ['check the working tree', 'ok'],
      ['do the work', 'ok'],
    ]);
    expect(r.journal.steps[1]!.ops.map((o) => o.kind)).toEqual(['sh', 'hole']);
    expect(r.journal.holes).toHaveLength(1);
    expect(r.journal.logs).toEqual(['All done.']);
    expect(r.baseline?.from).toBe(2);
    expect(data.run(ctx, 'run_missing')).toBeNull();
    ctx.done();
  });

  it('adds up hole spending, and suggestions with what the tasks cost so far', () => {
    seedDashboard({ home: home.dir, cwd: repo.dir, now: NOW });
    const ctx = ctxFor();
    const h = data.holes(ctx);
    expect(h.map((x) => x.script).sort()).toEqual([
      'release-patch',
      'triage-issues',
      'weekly-report',
    ]);
    const rel = h.find((x) => x.script === 'release-patch')!;
    expect(rel).toMatchObject({ hole: 'write release-notes', calls: 23, cached: 6 });
    const [s] = data.suggestions(ctx);
    expect(s).toMatchObject({
      id: 'sug_photos',
      times: 2,
      intent: 'resize the product photos for the shop',
    });
    expect(s!.spent!.tokens).toBeGreaterThan(150_000);
    ctx.done();
  });

  it('copes with worst cases: long names, huge counts, a script that never ran', () => {
    seedDashboard({ home: home.dir, cwd: repo.dir, now: NOW, worst: true });
    const ctx = ctxFor();
    const lib = data.library(ctx);
    const big = lib.find((s) => s.name.startsWith('regenerate-all'))!;
    expect(big.runs).toBe(1250);
    expect(big.saved.tokens).toBeGreaterThan(10_000_000_000);
    expect(lib.find((s) => s.name === 'never-ran')).toMatchObject({
      runs: 0,
      lastRun: null,
      saved: { tokens: 0, usd: 0 },
    });
    expect(data.runs(ctx, { limit: 5000 })).toHaveLength(1000);
    ctx.done();
  });

  it('reports settings that exist, not made-up ones', () => {
    const s = data.settings(ctxFor());
    expect(s).toMatchObject({
      capturePaused: false,
      home: home.dir,
      builtins: [],
      triggers: [],
      reflexignore: false,
    });
    expect(s.pricesAsOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
