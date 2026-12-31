import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { segment } from '../src/segment.ts';
import { IN_CODE } from '../src/synth.ts';
import { compileCluster } from '../src/unify.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

/** The helper a script gets for a place. */
const helper = (place: keyof typeof IN_CODE) =>
  new Function('value', IN_CODE[place].body.join('\n')) as (value: unknown) => string;
const run = (code: string) => new Function('j', code) as (j: object) => unknown;
/** Any text, with the signs that end a string or start code made likely. */
const text = fc
  .array(fc.oneof(fc.constantFrom(...'\'"`\\$?{}()/*;.\n\r\u2028'), fc.string()))
  .map((a) => a.join(''));

describe('a value written into a small program stays a value', () => {
  it('in strings, backquotes and as an object key', () => {
    fc.assert(
      fc.property(text, (v) => {
        const s = helper('string')(v);
        expect(run(`return '${s}'`)({})).toBe(v);
        expect(run(`return "${s}"`)({})).toBe(v);
        // JavaScript reads a carriage return between backquotes as a new line.
        expect(run(`return \`${helper('template')(v)}\``)({})).toBe(v.replace(/\r\n?/g, '\n'));
        fc.pre(v !== '__proto__');
        expect(run(`return { ${helper('key')(v)}: 1 }`)({})).toEqual({ [v]: 1 });
      }),
    );
  });

  it('after a dot, one key per part', () => {
    const key = text.map((t) => t.replace(/\./g, '')).filter((t) => t !== '' && t !== '__proto__');
    fc.assert(
      fc.property(key, key, (a, b) => {
        const j = { [a]: {} };
        run(`j${helper('member')(`${a}.${b}`)}=1`)(j);
        expect(j).toEqual({ [a]: { [b]: 1 } });
      }),
    );
    expect(helper('member')('cart.promo')).toBe('.cart.promo');
    expect(() => helper('member')('cart..x')).toThrow('Cannot use "cart..x" as a key');
  });

  it('in comments, which it cannot end', () => {
    fc.assert(
      fc.property(text, (v) => {
        expect(run(`// ${helper('comment')(v)}\nreturn 1`)({})).toBe(1);
        expect(run(`/* ${helper('comment')(v)} */ return 1`)({})).toBe(1);
      }),
    );
  });

  it('stops the run where only a name, a number or plain text fits', () => {
    for (const place of ['name', 'part', 'number', 'plain'] as const)
      for (const v of ['f()', "'", '`', '${x}', '\\', 'a\nb', 'a/b'])
        expect(() => helper(place)(v), `${place} ${v}`).toThrow('Cannot use');
    expect(() => helper('name')('a;b')).toThrow('Cannot use');
    expect(helper('name')('cart.promo')).toBe('cart.promo');
    expect(helper('number')('5')).toBe('5');
  });
});

describe('compiled scripts', () => {
  const compiled = (command: (key: string, text: string) => string, tool = 'Bash') => {
    const eps = [
      ['cart.promo', 'Promo'],
      ['cart.gift', 'Gift'],
    ].map(([key, value], i) => {
      const b = new SessionBuilder(`s${i}`).start();
      b.prompt(`add the translation key ${key} with the text "${value}" to every file`);
      b.bash(command(key!, value!)).stop();
      for (const l of b.lines) if (l.data.tool) l.data.tool = tool;
      return segment(b.lines, { root: ROOT })[0]!;
    });
    const r = compileCluster(eps);
    if (!r.ok) throw new Error(r.reason);
    return r.source;
  };
  const program = (key: string, value: string) =>
    `const fs=require("fs");const j=JSON.parse(fs.readFileSync("en.json"));j.${key}="${value}";fs.writeFileSync("en.json",JSON.stringify(j))`;

  it.each([
    ['node -e', (k: string, t: string) => `node -e '${program(k, t)}'`, 'Bash'],
    ['a heredoc', (k: string, t: string) => `node <<'EOF'\n${program(k, t)}\nEOF`, 'Bash'],
    [
      'double quotes with a loop variable',
      (k: string, t: string) =>
        `for l in en de; do node -e "const fs=require('fs');const p='$l.json';const j=JSON.parse(fs.readFileSync(p));j.${k}='${t}';fs.writeFileSync(p,JSON.stringify(j,null,2)+\\"\\n\\")"; done`,
      'Bash',
    ],
    ['PowerShell', (k: string, t: string) => `node -e '${program(k, t)}'`, 'PowerShell'],
  ])('write a key as a key and a text as a text: %s', (_, command, tool) => {
    const source = compiled(command, tool);
    expect(source).toMatch(/asMember\(params\.\w+\)/);
    expect(source).toMatch(/inCode\(params\.\w+\)/);
    // No value goes into the program without one of the two.
    const step = source.slice(source.indexOf('run('));
    expect(step).not.toMatch(/\$\{(?:String\()?params\./);
  });
});
