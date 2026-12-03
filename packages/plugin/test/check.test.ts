import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import check from '../library/check/script.ts';
import { folder, repo, run } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

// Node scripts stand in for real tools so the test runs the same on every OS.
const pkg = (scripts: Record<string, string>) =>
  JSON.stringify({ name: 'fx', version: '1.0.0', private: true, scripts }, null, 2);

describe('check', () => {
  it('runs the project scripts and reports only the failures', async () => {
    const r = repo({
      'package.json': pkg({ lint: 'node lint.js', typecheck: 'node -e ""', test: 'node test.js' }),
      'lint.js':
        "console.log('\\n' + process.cwd() + '/src/a.js\\n  3:7  error  \\'x\\' is assigned a value but never used  no-unused-vars\\n\\n1 problem'); process.exit(1);",
      'test.js':
        "console.log(' FAIL  test/math.test.ts > math > adds\\nAssertionError: expected 3 to be 4\\n ❯ test/math.test.ts:5:15'); process.exit(1);",
    });
    cleanups.push(r.cleanup);
    const res = await run(check, r.dir);
    expect(res.status).toBe('aborted');
    expect(res.error).toMatch(/2 of 3 checks failed: npm run lint, npm test/);
    expect(res.logs).toContain('✓ npm run typecheck');
    expect(res.logs).toContain("3:7  no-unused-vars  'x' is assigned a value but never used");
    expect(res.logs).toContain('✗ math > adds  (test/math.test.ts:5)');
    expect(res.logs).toContain('src/a.js');
    const report = readFileSync(join(r.dir, '.reflex/out/check.md'), 'utf8');
    expect(report).toContain('## npm test (`npm test`)');
    expect(readFileSync(join(r.dir, '.reflex/out/.gitignore'), 'utf8')).toBe('*\n');
  });

  it('passes when everything passes, and runs one kind on request', async () => {
    const r = repo({
      'package.json': pkg({ lint: 'node -e ""', test: 'node -e "console.log(1)"' }),
    });
    cleanups.push(r.cleanup);
    const all = await run(check, r.dir);
    expect(all.status).toBe('ok');
    expect(all.returned).toEqual({ ok: true, failed: [], summary: 'All 2 checks passed' });
    const one = await run(check, r.dir, { only: 'tests' });
    expect(one.steps.map((s) => s.name)).toEqual(['find the project tools', 'npm test']);
    expect(existsSync(join(r.dir, '.reflex'))).toBe(false);
  });

  it('says so when a project has nothing to run', async () => {
    const f = folder({ 'package.json': pkg({}) });
    cleanups.push(f.cleanup);
    const res = await run(check, f.dir);
    expect(res.status).toBe('aborted');
    expect(res.error).toMatch(/No checks found/);
  });

  it('skips tools that are not installed instead of failing', async () => {
    const r = repo({
      'package.json': pkg({ lint: 'definitely-not-a-real-tool-xyz .', test: 'node -e ""' }),
    });
    cleanups.push(r.cleanup);
    const res = await run(check, r.dir);
    expect(res.status).toBe('ok');
    expect(res.logs).toContain('- npm run lint: not installed, skipped');
  });
});
