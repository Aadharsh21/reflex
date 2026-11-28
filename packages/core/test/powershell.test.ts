import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  canonicalPowerShell,
  classifyPowerShell,
  parsePowerShell,
  powerShellUsesNetwork,
  quotePs,
} from '../src/powershell.ts';

const argvs = (src: string) =>
  parsePowerShell(src)?.items.map((i) => i.commands.map((c) => c.words.map((w) => w.value)));

describe('PowerShell reader', () => {
  it('reads simple commands, quotes and separators', () => {
    expect(argvs('npm version minor --no-git-tag-version')).toEqual([
      [['npm', 'version', 'minor', '--no-git-tag-version']],
    ]);
    expect(argvs(`git commit -m 'it''s done'; git push`)).toEqual([
      [['git', 'commit', '-m', "it's done"]],
      [['git', 'push']],
    ]);
    expect(argvs('git add -A && git commit -m "fix: a`"b"')).toEqual([
      [['git', 'add', '-A']],
      [['git', 'commit', '-m', 'fix: a"b']],
    ]);
    expect(argvs('Get-ChildItem src | Select-String TODO')).toEqual([
      [
        ['Get-ChildItem', 'src'],
        ['Select-String', 'TODO'],
      ],
    ]);
    expect(argvs("& 'C:\\Program Files\\Git\\bin\\git.exe' status")).toEqual([
      [['C:\\Program Files\\Git\\bin\\git.exe', 'status']],
    ]);
    expect(argvs('npm test 2>&1 > out.txt')).toEqual([[['npm', 'test']]]);
    const r = parsePowerShell('npm test > out.txt')!.items[0]!.commands[0]!.redirects;
    expect(r).toEqual([{ op: '>', target: expect.objectContaining({ value: 'out.txt' }) }]);
  });

  it('marks variables and refuses script blocks and subexpressions', () => {
    expect(parsePowerShell('echo $env:USERNAME')!.items[0]!.commands[0]!.words[1]!.expands).toBe(
      true,
    );
    expect(parsePowerShell("echo '$notvar'")!.items[0]!.commands[0]!.words[1]!.expands).toBe(false);
    for (const s of [
      'Get-Process | Where-Object { $_.CPU -gt 1 }',
      'echo $(git rev-parse HEAD)',
      "@'\nhere\n'@",
      '[Console]::WriteLine(1)',
      "echo 'unclosed",
    ]) {
      expect(parsePowerShell(s), s).toBeNull();
      expect(classifyPowerShell(s).effect).toBe('unknown');
    }
  });

  it('records word positions that slice back to the source', () => {
    const src = `git tag 'v2.3.0'  ; npm  publish`;
    for (const item of parsePowerShell(src)!.items)
      for (const c of item.commands)
        for (const w of c.words) expect(src.slice(w.start, w.end)).toBe(w.text);
  });

  it('quotePs round-trips any value as one argument', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const v = s.replace(/[\0\r\n`"]/g, '');
        if (v === '') return;
        expect(argvs(`echo ${quotePs(v)}`)).toEqual([[['echo', v]]]);
      }),
      { numRuns: 1000 },
    );
  });

  it('classifies cmdlets and native programs', () => {
    const cases: [string, string][] = [
      ['Get-ChildItem -Recurse src', 'read'],
      ['Get-Content package.json | ConvertFrom-Json', 'read'],
      ['Test-Path dist', 'read'],
      ['Write-Output hello', 'pure'],
      ['Set-Content -Path a.txt -Value hi', 'local-write'],
      ['Remove-Item -Recurse -Force dist', 'local-write'],
      ['New-Item -ItemType Directory build', 'local-write'],
      ['git status', 'read'],
      ['git push origin main', 'external'],
      ['npm publish', 'external'],
      ['npm version minor --no-git-tag-version', 'local-write'],
      ['gh pr create --fill', 'external'],
      ['Invoke-RestMethod https://api.example.com/items', 'read'],
      ['Invoke-RestMethod -Method Post https://api.example.com/items', 'external'],
      ['iwr https://example.com -OutFile a.zip', 'local-write'],
      ['Start-Process notepad', 'unknown'],
      ['echo hi > out.txt', 'local-write'],
      ['npm test > $null', 'local-write'],
      ['Get-Frobnicator', 'read'],
    ];
    for (const [cmd, effect] of cases) expect(classifyPowerShell(cmd).effect, cmd).toBe(effect);
  });

  it('builds quoting-independent keys and spots network use', () => {
    expect(canonicalPowerShell(`git commit -m 'a b'`)).toBe(
      canonicalPowerShell('git  commit -m "a b"'),
    );
    expect(canonicalPowerShell('echo $(x)')).toMatch(/^ps-raw:/);
    expect(powerShellUsesNetwork('git fetch origin')).toBe(true);
    expect(powerShellUsesNetwork('Invoke-WebRequest https://x.test')).toBe(true);
    expect(powerShellUsesNetwork('npm version patch')).toBe(false);
    expect(powerShellUsesNetwork('{ x }')).toBe(true);
  });
});
