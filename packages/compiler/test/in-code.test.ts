import { execFileSync } from 'node:child_process';
import { readSed, sedPlaces } from '@reflex/core/sed';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { segment } from '../src/segment.ts';
import { IN_CODE } from '../src/synth.ts';
import { compileCluster } from '../src/unify.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

/** The helper a script gets for a place. */
const helper = (place: keyof typeof IN_CODE) =>
  new Function('value', 'end', IN_CODE[place].body.join('\n')) as (
    value: unknown,
    end?: string,
  ) => string;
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

describe('a value written into a sed or awk command stays a value', () => {
  const sedText = fc
    .array(fc.oneof(fc.constantFrom(...'/#|;\\\\&[]*{}\n\new'), fc.string()))
    .map((a) => a.join(''));

  it('in a pattern and in the new text, which it cannot end', () => {
    fc.assert(
      fc.property(sedText, sedText, fc.constantFrom('/', '#', '|', ','), (a, b, end) => {
        const pattern = helper('sedPattern')(a, end);
        const text = helper('sedReplacement')(b, end);
        const script = `s${end}${pattern}${end}${text}${end}g`;
        expect(readSed(script)).toEqual({ runs: false, writes: false });
        const start = script.length - 2 - text.length;
        const stop = start + text.length;
        const edges = sedPlaces(script, [
          { start, end: start },
          { start: stop, end: stop },
        ]);
        expect(edges).toEqual([`sedReplacement:${end}`, `sedReplacement:${end}`]);
      }),
    );
  });

  it('in added lines, which it cannot leave', () => {
    fc.assert(
      fc.property(sedText, (v) => {
        const script = `1a ${helper('sedText')(v)}`;
        expect(readSed(script)).toEqual({ runs: false, writes: false });
        expect(sedPlaces(script, [{ start: 3, end: script.length }])).toEqual(['sedText']);
      }),
    );
  });

  it.skipIf(process.platform === 'win32')('and sed itself writes it as it is', () => {
    const sed = (script: string, input: string) =>
      execFileSync('sed', [script], { input: `${input}\n`, encoding: 'utf8' }).slice(0, -1);
    for (const v of ['a/b', 'a&b', 'a\\nb', 'x/;w out\n1e id', '[*', '\\', '$^.', "it's"]) {
      expect(sed(`s/x/${helper('sedReplacement')(v, '/')}/`, 'x')).toBe(v);
      if (!v.includes('\n') && !v.includes('\\'))
        expect(sed(`s/x${helper('sedPattern')(v, '/')}y/ok/`, `x${v}y`)).toBe('ok');
    }
  });

  it.skipIf(process.platform === 'win32')('and a JSON file stays valid', () => {
    const inJson = (v: string) => JSON.stringify(v).slice(1, -1);
    for (const v of ['Don\'t "wait"', 'C:\\new\\1', 'a\nb', 'Tom & "Jerry" a/b', '\\"', '[x]*.']) {
      const sed = (script: string, input: string) =>
        execFileSync('sed', [script], { input: `${input}\n`, encoding: 'utf8' });
      const written = sed(`s/{}/{"k": "${helper('sedReplacement')(inJson(v), '/')}"}/`, '{}');
      expect(JSON.parse(written)).toEqual({ k: v });
      const found = sed(`s/"${helper('sedPattern')(inJson(v), '/')}"/"found"/`, written);
      expect(JSON.parse(found)).toEqual({ k: 'found' });
      // macOS only knows `a` with a backslash and a new line.
      const added = sed(`1a\\\n${helper('sedText')(`{"k": "${inJson(v)}"}`)}`, '');
      expect(JSON.parse(added)).toEqual({ k: v });
    }
  });

  it('or stops the run', () => {
    for (const v of ['"', 'x;y', '{', '$1', '|', '>', '\n', '(', '\\'])
      expect(() => helper('awk')(v), v).toThrow('Cannot use');
    expect(helper('awk')('docs/a-b_1.md')).toBe('docs/a-b_1.md');
    expect(() => helper('line')('out\n1e id')).toThrow('Cannot use');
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

  it.each([
    ['sed', 's/^x$/KEY=TEXT/', /="?\$\{inReplacement\(params\.\w+, '\/'\)\}/],
    ['sed -n -e', 's#KEY#TEXT#p', /inPattern\(params\.\w+, '#'\)/],
    ['sed', '$a KEY=TEXT', /inSedText\(params\.\w+\)/],
    ['awk', '/KEY/{print "TEXT"}', /inAwk\(params\.\w+\)/],
    ['find . -name main.txt -exec sed -i', 's/KEY/TEXT/', /inReplacement\(params\.\w+, '\/'\)/],
  ])('write a value in %s as text: %s', (program, script, expected) => {
    const command = (k: string, t: string) =>
      `${program} '${script.replace('KEY', k).replace('TEXT', t)}' ${program.startsWith('find') ? "'{}' +" : 'main.txt > out.txt'}`;
    for (const tool of program.startsWith('find') ? ['Bash'] : ['Bash', 'PowerShell']) {
      const source = compiled(command, tool);
      expect(source).toMatch(expected);
      const step = source.slice(source.indexOf('=> ', source.indexOf('step(')));
      expect(step).not.toMatch(/\$\{(?:String\()?params\./);
    }
  });

  it('escapes a text for JSON where sed writes it between quotes in a JSON file', () => {
    const step = (command: (k: string, t: string) => string) => {
      const source = compiled(command);
      return source.slice(source.indexOf('=> ', source.indexOf('step(')));
    };
    const loop = step(
      (k, t) => `for f in locales/*.json; do sed -i 's/{}/{"${k}": "${t}"}/' "$f"; done`,
    );
    expect(loop).toMatch(/inReplacement\(inJson\(params\.\w+\), '\/'\).*inReplacement\(inJson\(/);
    expect(loop).toContain('function inJson(');
    expect(step((k, t) => `sed -i 's/{}/{"${k}": "${t}"}/' main.js`)).not.toContain('inJson');
    expect(step((k, t) => `sed -i 's/${k}/${t}/' main.json`)).not.toContain('inJson');
  });
});
