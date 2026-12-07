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
  it('reads here-strings and `if ($?) { ... }` blocks (the live eval release commit)', () => {
    const cmd =
      "git add -A; git commit -q -m @'\nchore(release): 1.3.0\n\nbody line\n'@; if ($?) { git tag v1.3.0 }; git tag";
    const list = parsePowerShell(cmd)!;
    expect(
      list.items.map((i) => [i.commands.map((c) => c.words.map((w) => w.value)), i.op]),
    ).toEqual([
      [[['git', 'add', '-A']], ';'],
      [[['git', 'commit', '-q', '-m', 'chore(release): 1.3.0\n\nbody line']], '&&'],
      [[['git', 'tag', 'v1.3.0']], ';'],
      [[['git', 'tag']], null],
    ]);
    expect(classifyPowerShell(cmd)).toMatchObject({ effect: 'local-write', parsed: true });
    expect(argvs('npm test; if ($LASTEXITCODE -eq 0) { git push }')).toEqual([
      [['npm', 'test']],
      [['git', 'push']],
    ]);
    // `@"` expands like `"`; other blocks stay unparsed.
    const expanding = parsePowerShell('echo @"\nhi $name\n"@')!.items[0]!.commands[0]!.words[1]!;
    expect(expanding).toMatchObject({ value: 'hi $name', expands: true });
    expect(argvs('git commit -m "fix(api): a (b)"')).toEqual([
      [['git', 'commit', '-m', 'fix(api): a (b)']],
    ]);
    expect(parsePowerShell('echo "$(git rev-parse HEAD)"')).toBeNull();
    expect(parsePowerShell('if ($x) { git push }')).toBeNull();
    expect(parsePowerShell("foreach ($f in 'a','b') { Remove-Item $f }")).toBeNull();
    expect(parsePowerShell('if ($?) { git push')).toBeNull();
  });

  it('classifies small scripts by what they can do, and nothing it does not know', () => {
    // The second live eval: Claude replaced a version in two files this way.
    const replace =
      "foreach ($f in 'README.md','docs\\install.md') { $c = [IO.File]::ReadAllText($f); [IO.File]::WriteAllText($f, $c.Replace('acme-cli@1.5.0','acme-cli@1.6.0')) }; git diff --stat; Select-String -Path README.md -Pattern 'acme-cli@'";
    expect(classifyPowerShell(replace)).toMatchObject({ effect: 'local-write', parsed: false });
    expect(powerShellUsesNetwork(replace)).toBe(false);
    expect(powerShellUsesNetwork("foreach ($f in 'a') { Invoke-WebRequest https://x }")).toBe(true);
    expect(powerShellUsesNetwork("foreach ($f in 'a') { npm install }")).toBe(true);
    expect(classifyPowerShell("foreach ($f in 'a') { git push }").effect).toBe('external');
    expect(classifyPowerShell('if ($?) { curl -X POST https://x }').effect).toBe('external');
    expect(classifyPowerShell('$x = Remove-Item notes.md').effect).not.toMatch(/^(?:pure|read)$/);
    // A filter block that only reads properties is a read.
    expect(classifyPowerShell('Get-Process | Where-Object { $_.CPU -gt 1 }').effect).toBe('read');
    for (const unsafe of [
      "foreach ($f in 'a') { & $f }",
      "$x = 'rm'; iex $x",
      'foreach ($f in (Get-ChildItem)) { Remove-Item $f }',
      '$c = [Net.WebClient]::new()',
      "[IO.File]::Delete('x')",
      'Get-ChildItem | ForEach-Object { $_.Delete() }',
      "$p = 'x'; [IO.File]::WriteAllText($p, 'y'); Start-Process notepad",
      'echo "$(whoami)"',
    ])
      expect(classifyPowerShell(unsafe).effect, unsafe).toBe('unknown');
  });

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

  it('splits a token that starts with a quote where PowerShell does', () => {
    // PowerShell ends a token that opens with a quote at the closing quote: `"a "'b'` is two
    // arguments (PowerShell/PowerShell#15888). A token that starts unquoted runs on: `x"a "'b'`.
    expect(argvs(`git commit -m "chore: "'1.2.1'" done"`)).toEqual([
      [['git', 'commit', '-m', 'chore: ', '1.2.1', ' done']],
    ]);
    expect(argvs(`git commit -m c"hore: "'1.2.1'" done"`)).toEqual([
      [['git', 'commit', '-m', 'chore: 1.2.1 done']],
    ]);
    expect(argvs(`git tag v'1.2.1' --message="a b"`)).toEqual([
      [['git', 'tag', 'v1.2.1', '--message=a b']],
    ]);
  });

  it('marks variables and refuses script blocks and subexpressions', () => {
    expect(parsePowerShell('echo $env:USERNAME')!.items[0]!.commands[0]!.words[1]!.expands).toBe(
      true,
    );
    expect(parsePowerShell("echo '$notvar'")!.items[0]!.commands[0]!.words[1]!.expands).toBe(false);
    // A bare here-string only prints its text.
    expect(parsePowerShell("@'\nhere\n'@")).toBeNull();
    expect(classifyPowerShell("@'\nhere\n'@").effect).toBe('pure');
    for (const s of ['echo $(git rev-parse HEAD)', '[Console]::WriteLine(1)', "echo 'unclosed"]) {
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
