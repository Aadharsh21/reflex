import { tmpdir } from 'node:os';
import { quoteArg } from '@reflex/core/bash';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bashArgs, execBash, execBashSync } from '../src/shell.ts';

/**
 * One argument as Git Bash reads it from the line Windows hands over (`quoted` and `globify` in
 * the MSYS2 runtime's dcrt0.cc): inside double quotes, `\\` is `\` and `\"` is `"`.
 */
function gitBashReads(arg: string): string {
  let out = '';
  let i = 0;
  let inside = false;
  for (; i < arg.length; i++) {
    if (!inside) {
      if (/\s/.test(arg[i]!)) break;
      if (arg[i] === '"') inside = true;
      else out += arg[i];
    } else if (arg[i] === '\\' && /["\\]/.test(arg[i + 1] ?? '')) out += arg[++i];
    else if (arg[i] === '"') inside = false;
    else out += arg[i];
  }
  expect(i, 'the argument ends before the command does').toBe(arg.length);
  return out;
}

const text = fc
  .array(fc.oneof(fc.constantFrom(...'\\\\\\"\'$`/;{}*?@~ \n'), fc.string()))
  .map((a) => a.join('').replace(/[\0\r]/g, ''));

describe('a command handed to Git Bash', () => {
  it('is read back as it was written', () => {
    fc.assert(
      fc.property(text, (command) => {
        const { args, options } = bashArgs(
          'C:\\Program Files\\Git\\bin\\bash.exe',
          command,
          'win32',
        );
        expect(args[0]).toBe('-c');
        expect(gitBashReads(args[1]!)).toBe(command);
        expect(options).toEqual({
          argv0: '"C:\\Program Files\\Git\\bin\\bash.exe"',
          windowsVerbatimArguments: true,
        });
      }),
    );
  });

  it('is left alone where a program gets its arguments as a list', () => {
    expect(bashArgs('/bin/bash', 'echo "a\\\\b"', 'linux')).toEqual({
      args: ['-c', 'echo "a\\\\b"'],
      options: {},
    });
  });
});

describe('values that reach Bash, on this system', () => {
  const values = [
    'a\\b',
    'a\\\\b',
    'a\\\\\\\\b',
    'C:\\new\\',
    "x\\\\';y",
    "x\\\\\\';y",
    'x\\\\\\"y"',
    '\\\\$(echo no)\\\\`echo no`',
    'x\\\\/;s/a',
    '{a,b} * ? [x] ~ @x %PATH% !x ^ & |',
    'two\nlines\\\\',
    ...fc.sample(text, { numRuns: 30, seed: 7 }).filter((v) => v !== ''),
  ];
  const command = `printf '<%s>' ${values.map(quoteArg).join(' ')}`;
  const expected = values.map((v) => `<${v}>`).join('');

  it('are the same there', async () => {
    expect(execBashSync(command, tmpdir()).stdout).toBe(expected);
    expect((await execBash(command, { cwd: tmpdir() })).stdout).toBe(expected);
  });

  it('and in a program that Bash starts', () => {
    // Git Bash rewrites what looks like a path for a Windows program: not tested here.
    const list = values.slice(0, 11).filter((v) => !v.includes('/'));
    const r = execBashSync(
      `node -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- ${list.map(quoteArg).join(' ')}`,
      tmpdir(),
    );
    expect(JSON.parse(r.stdout)).toEqual(list);
  });

  it('with no backslash, quote or space in the command', () => {
    expect(execBashSync('pwd;echo', tmpdir()).exitCode).toBe(0);
    expect(execBashSync('echo \\\\a', tmpdir()).stdout).toBe('\\a\n');
  });
});
