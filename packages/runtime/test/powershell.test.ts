import { describe, expect, it } from 'vitest';
import { defineReflex } from '../src/index.ts';
import { runScript } from '../src/runner.ts';
import { execPowerShell, findPowerShell } from '../src/shell.ts';
import { fixtureRepo, git } from './fixture.ts';

// GitHub's Windows, macOS and Linux runners all ship PowerShell 7, so CI always runs these.
const available = findPowerShell() !== null;
const run = available || process.env.CI ? it : it.skip;

describe('runtime: ps (PowerShell)', () => {
  run('quotes interpolated values and reports native exit codes', async () => {
    const r = fixtureRepo();
    try {
      const s = defineReflex({
        name: 'ps-basics',
        description: 'x',
        run: async ({ ps }) => {
          const tricky = `it's "quoted" $HOME; Remove-Item x`;
          const echoed = await ps`Write-Output ${tricky}`;
          const code = await ps.as('read')`node -e "process.exit(3)"`.nothrow();
          const unicode = await ps`Write-Output ${'café ✓'}`;
          return [echoed.stdout.trim(), code.exitCode, unicode.stdout.trim()];
        },
      });
      const res = await runScript(s, { cwd: r.dir });
      expect(res.status, res.error).toBe('ok');
      expect(res.returned).toEqual([`it's "quoted" $HOME; Remove-Item x`, 3, 'café ✓']);
    } finally {
      r.cleanup();
    }
  });

  run('exits with the last program code, not with a silenced cmdlet error', async () => {
    const r = fixtureRepo();
    try {
      const code = async (cmd: string) => (await execPowerShell(cmd, { cwd: r.dir })).exitCode;
      expect(await code('Get-Item nope -ErrorAction SilentlyContinue')).toBe(0);
      expect(await code('git rev-parse --verify nope')).not.toBe(0);
      expect(await code('throw "stop"')).toBe(1);
    } finally {
      r.cleanup();
    }
  });

  run('classifies, records and replays PowerShell like Bash', async () => {
    const r = fixtureRepo();
    try {
      const s = defineReflex({
        name: 'ps-tag',
        description: 'x',
        effects: ['read', 'local-write', 'external'],
        run: async ({ ps, step }) => {
          await step('tag', () => ps`git tag v5.0.0`);
          await step.external('push', () => ps`git push origin v5.0.0`);
        },
      });
      const held = await runScript(s, { cwd: r.dir });
      expect(held.status).toBe('held');
      git(r.dir, 'tag', '-d', 'v5.0.0');
      const rec = await runScript(s, { cwd: r.dir, mode: 'record', allowExternal: true });
      expect(rec.status, rec.error).toBe('ok');
      expect(rec.cassette!.sh.map((x) => x.shell)).toEqual(['powershell', 'powershell']);
      expect(git(r.remote, 'tag')).toContain('v5.0.0');
      git(r.dir, 'tag', '-d', 'v5.0.0');
      const v = await runScript(s, { cwd: r.dir, mode: 'verify', cassette: rec.cassette! });
      expect(v.status, v.error).toBe('ok');
      expect(v.ops.map((o) => [o.kind, o.outcome])).toEqual([
        ['ps', 'ran'],
        ['ps', 'replayed'],
      ]);
    } finally {
      r.cleanup();
    }
  });
});

describe('runtime: ps without PowerShell installed', () => {
  it('dry runs never need PowerShell for writes', async () => {
    const r = fixtureRepo();
    try {
      const s = defineReflex({
        name: 'ps-dry',
        description: 'x',
        run: async ({ ps }) => ps`Set-Content -Path a.txt -Value hi`,
      });
      const res = await runScript(s, { cwd: r.dir, mode: 'dry-run' });
      expect(res.status).toBe('ok');
      expect(res.ops[0]).toMatchObject({ kind: 'ps', effect: 'local-write', outcome: 'stubbed' });
    } finally {
      r.cleanup();
    }
  });
});
